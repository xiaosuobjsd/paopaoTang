const express = require('express');
const http = require('http');
const socketIo = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = socketIo(server);

app.use(express.static(path.join(__dirname, '..')));

// --- 游戏常量 ---
const GRID_SIZE = 40;
const ROWS = 15;
const COLS = 19;
const TICK_RATE = 30; // 服务器的更新频率 (30次/秒)
const MS_PER_TICK = 1000 / TICK_RATE; // 每次更新之间的时间间隔 (毫秒)

const PLAYER_COLORS = ['#ff9ff3', '#feca57', '#1dd1a1', '#54a0ff', '#ff6b6b', '#7ed6df'];

// --- 服务器状态存储 ---
let gameRooms = {};
let playerInfo = {};

// --- 修正后的辅助函数 ---
function getPublicRoomState(room) {
    if (!room) return null;
    const lobbyGameState = {
        players: room.gameState.players
    };
    return {
        id: room.id,
        name: room.name,
        hostId: room.hostId,
        gameState: lobbyGameState,
    };
}


// --- 辅助类与函数 ---
class Bomb {
    constructor(id, x, y, radius, ownerId, creationTime) {
        this.id = id;
        this.x = x; this.y = y;
        this.radius = radius;
        this.ownerId = ownerId;
        this.creationTime = creationTime;
        this.width = GRID_SIZE; this.height = GRID_SIZE;
        this.timer = 3000;
    }
    update(serverTime) {
        return serverTime - this.creationTime > this.timer;
    }
}

class Explosion {
    constructor(id, x, y, creationTime, immunePlayerId = null) {
        this.id = id;
        this.x = x; this.y = y;
        this.startTime = creationTime;
        this.duration = 400;
        this.immunePlayerId = immunePlayerId;
        this.width = GRID_SIZE; this.height = GRID_SIZE;
        this.isHarmless = false;
    }
    update(serverTime) {
        return serverTime - this.startTime > this.duration;
    }
}

function checkCollision(rect1, rect2) {
    if (!rect1 || !rect2) return false;
    return rect1.x < rect2.x + rect2.width &&
        rect1.x + rect1.width > rect2.x &&
        rect1.y < rect2.y + rect2.height &&
        rect1.y + rect1.height > rect2.y;
}

function checkPlayerExplosionCollision(player, explosion) {
    if (!player || !explosion) return false;
    if (explosion.immunePlayerId && player.id === explosion.immunePlayerId) {
        return false;
    }
    const x_overlap = Math.max(0, Math.min(player.x + player.width, explosion.x + explosion.width) - Math.max(player.x, explosion.x));
    const y_overlap = Math.max(0, Math.min(player.y + player.height, explosion.y + explosion.height) - Math.max(player.y, explosion.y));
    const intersectionArea = x_overlap * y_overlap;
    const playerArea = player.width * player.height;
    if (playerArea === 0) return false;
    return intersectionArea >= (playerArea * 0.5);
}

function createNewGameState() {
    let newState = {
        players: {}, walls: [], bricks: [], bombs: [], explosions: [], powerups: [],
        inProgress: false
    };
    for (let row = 0; row < ROWS; row++) {
        for (let col = 0; col < COLS; col++) {
            if (row === 0 || row === ROWS - 1 || col === 0 || col === COLS - 1 || (row % 2 === 0 && col % 2 === 0)) {
                newState.walls.push({ x: col * GRID_SIZE, y: row * GRID_SIZE, width: GRID_SIZE, height: GRID_SIZE });
            } else {
                const isSpawnArea = (row <= 2 && col <= 2) || (row >= ROWS - 3 && col >= COLS - 3) || (row <= 2 && col >= COLS - 3) || (row >= ROWS - 3 && col <= 2);
                if (!isSpawnArea && Math.random() < 0.6) {
                    newState.bricks.push({ x: col * GRID_SIZE, y: row * GRID_SIZE, width: GRID_SIZE, height: GRID_SIZE });
                }
            }
        }
    }
    return newState;
}

function getSpawnPosition(playersInRoom) {
    const spawnPositions = [
        { x: 1, y: 1 }, { x: COLS - 2, y: ROWS - 2 },
        { x: 1, y: ROWS - 2 }, { x: COLS - 2, y: 1 },
        { x: 1, y: Math.floor(ROWS / 2) }, { x: COLS - 2, y: Math.floor(ROWS / 2) },
        { x: Math.floor(COLS / 2), y: 1 }, { x: Math.floor(COLS / 2), y: ROWS - 2 }
    ];
    const takenPositions = new Set(Object.values(playersInRoom).map(p => `${Math.round(p.x / GRID_SIZE)},${Math.round(p.y / GRID_SIZE)}`));
    for (const pos of spawnPositions) {
        if (!takenPositions.has(`${pos.x},${pos.y}`)) return pos;
    }
    return spawnPositions[Math.floor(Math.random() * spawnPositions.length)];
}


function getRoomInfo() {
    return Object.values(gameRooms)
        .filter(room => !room.gameState.inProgress)
        .map(room => ({
            id: room.id,
            name: room.name,
            playerCount: Object.keys(room.gameState.players).length,
            inProgress: room.gameState.inProgress
        }));
}

// --- AI 功能 ---
function initializeBot(bot) {
    bot.isBot = true;
    bot.ai = {
        state: 'planning',
        currentTarget: null,
        currentPath: [],
        lastActionTime: 0,
        decisionCooldown: 100,
        placeBombCooldown: 1000,
        lastBombTime: 0,
        stuckCounter: 0,
        lastPosition: { x: bot.x, y: bot.y },
        strategy: 'SEEK_AND_DESTROY'
    };
}
function addBotToRoom(room) {
    const botId = `bot_${Date.now()}_${Math.random().toString(36).substr(2, 5)}`;
    const playerColor = room.availableColors.shift() || PLAYER_COLORS[0];
    const spawnPos = getSpawnPosition(room.gameState.players);
    const botCount = Object.values(room.gameState.players).filter(p => p.isBot).length;

    const newBot = {
        id: botId,
        name: `机器人 ${botCount + 1}`,
        x: spawnPos.x * GRID_SIZE, y: spawnPos.y * GRID_SIZE,
        width: GRID_SIZE * 0.8, height: GRID_SIZE * 0.8,
        color: playerColor, bombLimit: 1, bombsPlaced: 0,
        explosionRadius: 1, speed: 3, direction: 'down',
        isTrapped: false, trappedStartTime: null
    };

    initializeBot(newBot);
    room.gameState.players[botId] = newBot;
}

function moveBot(bot, keys, room) {
    const player = bot;
    if (!player || player.isTrapped) return;

    let intendedDx = (keys['ArrowLeft'] ? -1 : 0) + (keys['ArrowRight'] ? 1 : 0);
    let intendedDy = (keys['ArrowUp'] ? -1 : 0) + (keys['ArrowDown'] ? 1 : 0);
    if (intendedDx === 0 && intendedDy === 0) return;

    if (intendedDx !== 0 && intendedDy !== 0) {
        const magnitude = Math.sqrt(2);
        intendedDx /= magnitude;
        intendedDy /= magnitude;
    }

    const bombsAsObstacles = room.gameState.bombs.filter(bomb => !checkCollision(player, bomb));
    const obstacles = [...room.gameState.walls, ...room.gameState.bricks, ...bombsAsObstacles];
    const moveAmount = player.speed;

    player.x += intendedDx * moveAmount;
    for (const obstacle of obstacles) {
        if (checkCollision(player, obstacle)) {
            player.x = (intendedDx > 0) ? obstacle.x - player.width : obstacle.x + obstacle.width;
            break;
        }
    }

    player.y += intendedDy * moveAmount;
    for (const obstacle of obstacles) {
        if (checkCollision(player, obstacle)) {
            player.y = (intendedDy > 0) ? obstacle.y - player.height : obstacle.y + obstacle.height;
            break;
        }
    }

    if (intendedDx < 0) player.direction = 'left';
    if (intendedDx > 0) player.direction = 'right';
    if (intendedDy < 0) player.direction = 'up';
    if (intendedDy > 0) player.direction = 'down';
}

function botPlaceBomb(bot, room) {
    const player = bot;
    if (!player || player.isTrapped || player.bombsPlaced >= player.bombLimit) return;
    const gridX = Math.floor((player.x + player.width / 2) / GRID_SIZE);
    const gridY = Math.floor((player.y + player.height / 2) / GRID_SIZE);
    const bombX = gridX * GRID_SIZE; const bombY = gridY * GRID_SIZE;
    if (room.gameState.bombs.some(b => b.x === bombX && b.y === bombY)) return;

    player.bombsPlaced++;
    const newBomb = new Bomb(room.nextId++, bombX, bombY, player.explosionRadius, player.id, room.serverTime);
    room.gameState.bombs.push(newBomb);

    const newBombData = [newBomb.id, newBomb.x, newBomb.y, newBomb.ownerId];
    io.to(room.id).emit('gameStateUpdate', {
        timestamp: room.serverTime,
        newBombs: [newBombData]
    });
    bot.ai.lastBombTime = room.serverTime;
}

const BotAI = require('./bot_ai');
const botAI = new BotAI({ GRID_SIZE, ROWS, COLS });

function updateBot(bot, room) {
    if (bot.isTrapped) {
        bot.ai.currentPath = [];
        return;
    }
    const now = room.serverTime;

    if (bot.ai.currentPath && bot.ai.currentPath.length > 0) {
        const staticGrid = botAI.buildStaticGrid(room.gameState);
        const dangerMap = botAI.buildDangerMap(room.gameState, staticGrid, now);
        const nextStep = bot.ai.currentPath[0];

        const timeToArrive = botAI.getTimePerCell(bot) * botAI.TIME_SAFETY_BUFFER;

        if (timeToArrive >= dangerMap[nextStep.y][nextStep.x]) {
            bot.ai.currentPath = [];
        } else {
            const posChanged = Math.abs(bot.x - bot.ai.lastPosition.x) > 0.1 || Math.abs(bot.y - bot.ai.lastPosition.y) > 0.1;
            if (posChanged) {
                bot.ai.stuckCounter = 0;
            } else {
                bot.ai.stuckCounter++;
            }
            bot.ai.lastPosition = { x: bot.x, y: bot.y };

            if (bot.ai.stuckCounter > 15) {
                bot.ai.currentPath = [];
                bot.ai.stuckCounter = 0;
                return;
            }

            const nextPos = bot.ai.currentPath[0];
            const targetPixelX = nextPos.x * GRID_SIZE + (GRID_SIZE - bot.width) / 2;
            const targetPixelY = nextPos.y * GRID_SIZE + (GRID_SIZE - bot.height) / 2;
            const dx = targetPixelX - bot.x;
            const dy = targetPixelY - bot.y;
            const distance = Math.sqrt(dx * dx + dy * dy);

            if (distance < bot.speed * 1.5) {
                bot.ai.currentPath.shift();
                if (bot.ai.currentPath.length === 0) {
                    bot.x = targetPixelX;
                    bot.y = targetPixelY;
                    return;
                }
            }

            const keys = { ArrowLeft: false, ArrowRight: false, ArrowUp: false, ArrowDown: false };
            const originalSpeed = bot.speed;
            let moveSpeed = bot.speed;

            if (distance < moveSpeed) {
                moveSpeed = distance;
            }

            if (Math.abs(dx) > 0.1) {
                keys.ArrowRight = dx > 0;
                keys.ArrowLeft = dx < 0;
            }
            if (Math.abs(dy) > 0.1) {
                keys.ArrowDown = dy > 0;
                keys.ArrowUp = dy < 0;
            }

            bot.speed = moveSpeed;
            moveBot(bot, keys, room);
            bot.speed = originalSpeed;
            return;
        }
    }

    if (now - bot.ai.lastActionTime < bot.ai.decisionCooldown) {
        return;
    }
    bot.ai.lastActionTime = now;
    const newPlan = botAI.decideAction(bot, room.gameState, now);
    if (newPlan) {
        if (newPlan.type === 'move' && newPlan.path) {
            bot.ai.currentPath = newPlan.path;
        } else if (newPlan.type === 'bomb' && newPlan.safePath) {
            botPlaceBomb(bot, room);
            bot.ai.currentPath = newPlan.safePath;
        }
    }
}

// --- Socket.IO 连接逻辑 (无修改) ---
io.on('connection', (socket) => {
    console.log('User connected:', socket.id);
    socket.emit('connectionSuccess', { id: socket.id });

    socket.on('setPlayerName', (data) => {
        const playerName = data.name.trim();
        if (playerName && playerName.length > 0) {
            playerInfo[socket.id] = { name: playerName };
            socket.emit('nameSetSuccess');
            io.emit('roomListUpdate', getRoomInfo());
        }
    });

    function addPlayerToRoom(room, socket) {
        const playerColor = room.availableColors.shift() || PLAYER_COLORS[0];
        const spawnPos = getSpawnPosition(room.gameState.players);
        const playerName = (playerInfo[socket.id] && playerInfo[socket.id].name) || `玩家${socket.id.substring(0,4)}`;
        const newPlayer = {
            id: socket.id, name: playerName,
            x: spawnPos.x * GRID_SIZE, y: spawnPos.y * GRID_SIZE,
            width: GRID_SIZE * 0.8, height: GRID_SIZE * 0.8,
            color: playerColor, bombLimit: 1, bombsPlaced: 0,
            explosionRadius: 1, speed: 1, direction: 'down',
            isTrapped: false, trappedStartTime: null, isBot: false
        };
        room.gameState.players[socket.id] = newPlayer;
    }

    socket.on('createRoom', (data) => {
        const roomId = `room_${Date.now()}`;
        socket.join(roomId);
        socket.roomId = roomId;
        const hostName = (playerInfo[socket.id] && playerInfo[socket.id].name) || '玩家';
        gameRooms[roomId] = {
            id: roomId, name: data.name || `${hostName}的房间`,
            hostId: socket.id, availableColors: [...PLAYER_COLORS],
            gameState: createNewGameState(),
            loop: null
        };
        addPlayerToRoom(gameRooms[roomId], socket);
        const publicRoom = getPublicRoomState(gameRooms[roomId]);
        socket.emit('joinSuccess', publicRoom);
        io.to(roomId).emit('roomUpdate', publicRoom);
        io.emit('roomListUpdate', getRoomInfo());
    });

    socket.on('joinRoom', (data) => {
        const room = gameRooms[data.roomId];
        if (room && !room.gameState.inProgress && Object.keys(room.gameState.players).length < 4) {
            socket.join(data.roomId);
            socket.roomId = data.roomId;
            addPlayerToRoom(room, socket);
            const publicRoom = getPublicRoomState(room);
            socket.emit('joinSuccess', publicRoom);
            io.to(data.roomId).emit('roomUpdate', publicRoom);
            io.emit('roomListUpdate', getRoomInfo());
        }
    });

    socket.on('startGame', () => {
        const room = gameRooms[socket.roomId];
        if (room && room.hostId === socket.id && !room.gameState.inProgress) {
            room.gameState.inProgress = true;
            room.serverTime = 0;
            room.nextId = 0;
            const humanPlayerCount = Object.keys(room.gameState.players).length;
            if (humanPlayerCount < 4) {
                for (let i = 0; i < 4 - humanPlayerCount; i++) {
                    addBotToRoom(room);
                }
            }
            room.playerCountAtStart = Object.keys(room.gameState.players).length;
            io.to(socket.roomId).emit('gameStarted', room.gameState);
            io.emit('roomListUpdate', getRoomInfo());
            room.loop = setInterval(() => gameLoopForRoom(room), MS_PER_TICK);
        }
    });

    socket.on('playerInput', (keys) => {
        const room = gameRooms[socket.roomId];
        if (!room || !room.gameState.inProgress) return;
        const player = room.gameState.players[socket.id];
        if (!player || player.isTrapped || player.isBot) return;

        const intendedDx = (keys['ArrowLeft'] ? -1 : 0) + (keys['ArrowRight'] ? 1 : 0);
        const intendedDy = (keys['ArrowUp'] ? -1 : 0) + (keys['ArrowDown'] ? 1 : 0);
        if (intendedDx === 0 && intendedDy === 0) return;
        const bombsAsObstacles = room.gameState.bombs.filter(bomb => !checkCollision(player, bomb));
        const obstacles = [...room.gameState.walls, ...room.gameState.bricks, ...bombsAsObstacles];
        const moveAmount = player.speed;
        const correctionSpeed = 1.0;
        if (intendedDy !== 0 && intendedDx === 0) {
            const playerCenterX = player.x + player.width / 2;
            const currentColCenter = Math.floor(playerCenterX / GRID_SIZE) * GRID_SIZE + GRID_SIZE / 2;
            const diff = currentColCenter - playerCenterX;
            if (Math.abs(diff) > 0.1) {
                const correction = Math.sign(diff) * Math.min(Math.abs(diff), correctionSpeed);
                player.x += correction;
                if (obstacles.some(obs => checkCollision(player, obs))) { player.x -= correction; }
            }
        }
        if (intendedDx !== 0 && intendedDy === 0) {
            const playerCenterY = player.y + player.height / 2;
            const currentRowCenter = Math.floor(playerCenterY / GRID_SIZE) * GRID_SIZE + GRID_SIZE / 2;
            const diff = currentRowCenter - playerCenterY;
            if (Math.abs(diff) > 0.1) {
                const correction = Math.sign(diff) * Math.min(Math.abs(diff), correctionSpeed);
                player.y += correction;
                if (obstacles.some(obs => checkCollision(player, obs))) { player.y -= correction; }
            }
        }
        player.x += intendedDx * moveAmount;
        for (const obstacle of obstacles) { if (checkCollision(player, obstacle)) { player.x = (intendedDx > 0) ? obstacle.x - player.width : obstacle.x + obstacle.width; break; } }
        player.y += intendedDy * moveAmount;
        for (const obstacle of obstacles) { if (checkCollision(player, obstacle)) { player.y = (intendedDy > 0) ? obstacle.y - player.height : obstacle.y + obstacle.height; break; } }
        if (intendedDx < 0) player.direction = 'left'; if (intendedDx > 0) player.direction = 'right';
        if (intendedDy < 0) player.direction = 'up'; if (intendedDy > 0) player.direction = 'down';
    });

    socket.on('placeBomb', () => {
        const room = gameRooms[socket.roomId];
        if (!room || !room.gameState.inProgress) return;
        const player = room.gameState.players[socket.id];
        if (!player || player.isTrapped || player.isBot || player.bombsPlaced >= player.bombLimit) return;

        const gridX = Math.floor((player.x + player.width / 2) / GRID_SIZE);
        const gridY = Math.floor((player.y + player.height / 2) / GRID_SIZE);
        const bombX = gridX * GRID_SIZE; const bombY = gridY * GRID_SIZE;
        if (room.gameState.bombs.some(b => b.x === bombX && b.y === bombY)) return;

        player.bombsPlaced++;
        const newBomb = new Bomb(room.nextId++, bombX, bombY, player.explosionRadius, player.id, room.serverTime);
        room.gameState.bombs.push(newBomb);

        const newBombData = [newBomb.id, newBomb.x, newBomb.y, newBomb.ownerId];

        io.to(socket.roomId).emit('gameStateUpdate', {
            timestamp: room.serverTime,
            newBombs: [newBombData]
        });
    });

    function handlePlayerLeave(socket) {
        console.log('Handling player leave for:', socket.id);
        if (playerInfo[socket.id]) delete playerInfo[socket.id];
        const roomId = socket.roomId;
        if (!roomId || !gameRooms[roomId]) return;
        const room = gameRooms[roomId];
        const player = room.gameState.players[socket.id];
        if (player) {
            room.availableColors.push(player.color);
            delete room.gameState.players[socket.id];
            if (!room.gameState.inProgress) {
                if (Object.keys(room.gameState.players).length === 0) {
                    if (room.loop) clearInterval(room.loop);
                    delete gameRooms[roomId];
                } else if (socket.id === room.hostId) {
                    const newHostId = Object.keys(room.gameState.players)[0];
                    room.hostId = newHostId;
                    io.to(roomId).emit('roomUpdate', getPublicRoomState(room));
                } else {
                    io.to(roomId).emit('roomUpdate', getPublicRoomState(room));
                }
            } else {
                io.to(roomId).emit('gameStateUpdate', { timestamp: room.serverTime, disconnectedPlayerId: socket.id });
            }
        }
        io.emit('roomListUpdate', getRoomInfo());
    }

    socket.on('leaveRoom', () => { handlePlayerLeave(socket); });
    socket.on('disconnect', () => {
        console.log('User disconnected:', socket.id);
        handlePlayerLeave(socket);
    });
});

// --- 游戏逻辑函数 (无修改) ---
function createExplosion(room, x, y, radius, updates) {
    const gameState = room.gameState;
    const gridX = Math.floor(x / GRID_SIZE) * GRID_SIZE;
    const gridY = Math.floor(y / GRID_SIZE) * GRID_SIZE;
    const centralExplosion = new Explosion(room.nextId++, gridX, gridY, room.serverTime);
    gameState.explosions.push(centralExplosion);
    updates.newExplosions.push(centralExplosion);
    const directions = [{ x: 0, y: 1 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: -1, y: 0 }];
    for (const dir of directions) {
        for (let i = 1; i <= radius; i++) {
            const expX = gridX + dir.x * GRID_SIZE * i;
            const expY = gridY + dir.y * GRID_SIZE * i;
            const expRect = { x: expX, y: expY, width: GRID_SIZE, height: GRID_SIZE };
            if (gameState.walls.some(wall => checkCollision(expRect, wall))) break;
            const newExp = new Explosion(room.nextId++, expX, expY, room.serverTime);
            const hitBrick = gameState.bricks.some(brick => checkCollision(expRect, brick));
            if (hitBrick) newExp.isBrickStopper = true;
            gameState.explosions.push(newExp);
            updates.newExplosions.push(newExp);
            if (hitBrick) break;
        }
    }
}

function createBubblePopExplosion(room, x, y, triggeringPlayerId, updates) {
    const gridX = Math.floor(x / GRID_SIZE) * GRID_SIZE; const gridY = Math.floor(y / GRID_SIZE) * GRID_SIZE;
    const newExp = new Explosion(room.nextId++, gridX, gridY, room.serverTime, triggeringPlayerId);
    room.gameState.explosions.push(newExp);
    updates.newExplosions.push(newExp);
}

function handlePlayerItemDrops(player, gameState, updates) {
    if (!player) return;
    let collectedItems = [];
    for (let i = 0; i < player.bombLimit - 1; i++) collectedItems.push('bomb_up');
    for (let i = 0; i < player.explosionRadius - 1; i++) collectedItems.push('power_up');
    for (let i = 0; i < (player.speed - 1) / 0.5; i++) collectedItems.push('shoes');
    if (collectedItems.length === 0) return;
    for (let i = collectedItems.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1));[collectedItems[i], collectedItems[j]] = [collectedItems[j], collectedItems[i]]; }
    const dropCount = Math.min(Math.ceil(collectedItems.length / 2), 5);
    const itemsToDrop = collectedItems.slice(0, dropCount);
    const occupiedCells = new Set();
    [...gameState.walls, ...gameState.bricks, ...gameState.bombs, ...gameState.powerups].forEach(obj => { occupiedCells.add(`${Math.floor(obj.x / GRID_SIZE)},${Math.floor(obj.y / GRID_SIZE)}`); });
    let emptyCells = [];
    for (let row = 1; row < ROWS - 1; row++) { for (let col = 1; col < COLS - 1; col++) { if (!occupiedCells.has(`${col},${row}`)) emptyCells.push({ x: col * GRID_SIZE, y: row * GRID_SIZE }); } }
    const powerupTypeEnum = { 'bomb_up': 0, 'power_up': 1, 'shoes': 2 };
    itemsToDrop.forEach(itemType => {
        if (emptyCells.length > 0) {
            const randomIndex = Math.floor(Math.random() * emptyCells.length);
            const position = emptyCells.splice(randomIndex, 1)[0];
            const newPowerupObject = { x: position.x, y: position.y, type: itemType, width: GRID_SIZE, height: GRID_SIZE };
            gameState.powerups.push(newPowerupObject);
            updates.newPowerups.push([position.x, position.y, powerupTypeEnum[itemType]]);
        }
    });
}


function gameLoopForRoom(room) {
    const gameState = room.gameState;
    if (!gameState.inProgress) {
        if (room.loop) clearInterval(room.loop);
        return;
    }
    room.serverTime += MS_PER_TICK;
    Object.values(gameState.players).forEach(player => {
        if (player.isBot) updateBot(player, room);
    });
    const updates = {
        timestamp: room.serverTime, players: [], newBombs: [], newExplosions: [],
        explodedBombIds: [], expiredExplosionIds: [], destroyedBrickIndices: [],
        newPowerups: [], collectedPowerupIndices: [], trappedPlayerIds: [], killedPlayerIds: []
    };
    let bombsToExplode = gameState.bombs.filter(bomb => bomb.update(room.serverTime));
    let newlyDetonated;
    do {
        newlyDetonated = gameState.bombs.filter(b => !bombsToExplode.includes(b) && gameState.explosions.some(e => checkCollision(b, e)));
        bombsToExplode.push(...newlyDetonated);
    } while (newlyDetonated.length > 0);
    bombsToExplode.forEach(bomb => {
        const owner = gameState.players[bomb.ownerId];
        if (owner) owner.bombsPlaced = Math.max(0, owner.bombsPlaced - 1);
        createExplosion(room, bomb.x, bomb.y, bomb.radius, updates);
        updates.explodedBombIds.push(bomb.id);
    });
    if (bombsToExplode.length > 0) {
        gameState.bombs = gameState.bombs.filter(bomb => !bombsToExplode.includes(bomb));
    }
    const remainingExplosions = [];
    for (const exp of gameState.explosions) {
        if (exp.update(room.serverTime)) updates.expiredExplosionIds.push(exp.id);
        else remainingExplosions.push(exp);
    }
    gameState.explosions = remainingExplosions;
    for (let i = gameState.bricks.length - 1; i >= 0; i--) {
        const brick = gameState.bricks[i];
        if (gameState.explosions.some(exp => checkCollision(brick, exp))) {
            updates.destroyedBrickIndices.push(i);
            const dropChance = Math.random();
            let powerupType = null;
            if (dropChance < 0.20) powerupType = 'bomb_up';
            else if (dropChance < 0.40) powerupType = 'power_up';
            else if (dropChance < 0.70) powerupType = 'shoes';
            if (powerupType) {
                const powerupTypeEnum = { 'bomb_up': 0, 'power_up': 1, 'shoes': 2 };
                gameState.powerups.push({ x: brick.x, y: brick.y, type: powerupType, width: GRID_SIZE, height: GRID_SIZE });
                updates.newPowerups.push([brick.x, brick.y, powerupTypeEnum[powerupType]]);
            }
        }
    }
    if (updates.destroyedBrickIndices.length > 0) {
        updates.destroyedBrickIndices.sort((a, b) => b - a).forEach(index => gameState.bricks.splice(index, 1));
    }
    const playersToKill = new Set();
    const allPlayers = Object.values(gameState.players);
    const directionEnum = { 'down': 0, 'up': 1, 'left': 2, 'right': 3 };
    allPlayers.forEach(player => {
        for (let i = gameState.powerups.length - 1; i >= 0; i--) {
            if (checkCollision(player, gameState.powerups[i])) {
                const powerup = gameState.powerups.splice(i, 1)[0];
                if (powerup.type === 'bomb_up') player.bombLimit = Math.min(player.bombLimit + 1, 8);
                else if (powerup.type === 'power_up') player.explosionRadius = Math.min(player.explosionRadius + 1, 8);
                // --- 核心修复：根据玩家类型设置不同的速度上限 ---
                else if (powerup.type === 'shoes') {
                    // 判断是否为机器人，然后应用不同的速度上限
                    const maxSpeed = player.isBot ? 15 : 5;
                    if (player.speed < maxSpeed) {
                        player.speed += 0.5;
                    }
                }
                updates.collectedPowerupIndices.push(i);
            }
        }
        if (!player.isTrapped && gameState.explosions.some(exp => !exp.isBrickStopper && checkPlayerExplosionCollision(player, exp))) {
            player.isTrapped = true;
            player.trappedStartTime = room.serverTime;
            updates.trappedPlayerIds.push(player.id);
        }
        if (!player.isTrapped) {
            allPlayers.forEach(otherPlayer => {
                if (player.id !== otherPlayer.id && otherPlayer.isTrapped && checkCollision(player, otherPlayer)) {
                    createBubblePopExplosion(room, otherPlayer.x, otherPlayer.y, player.id, updates);
                    handlePlayerItemDrops(otherPlayer, gameState, updates);
                    playersToKill.add(otherPlayer.id);
                }
            });
        }
        if (player.isTrapped && room.serverTime - player.trappedStartTime > 5000) {
            playersToKill.add(player.id);
            handlePlayerItemDrops(player, gameState, updates);
        }
        updates.players.push([
            player.id, Math.round(player.x), Math.round(player.y),
            directionEnum[player.direction], player.isTrapped ? 1 : 0,
            player.bombLimit, player.explosionRadius, player.speed
        ]);
    });
    playersToKill.forEach(playerId => {
        const player = gameState.players[playerId];
        if (player) {
            room.availableColors.push(player.color);
            delete gameState.players[playerId];
            updates.killedPlayerIds.push(playerId);
            if (!player.isBot) io.to(playerId).emit('playerDied');
        }
    });
    const remainingPlayers = Object.values(gameState.players);
    if (remainingPlayers.length <= 1 && room.playerCountAtStart > 1) {
        console.log(`Game ended in room ${room.id}. Stopping loop.`);
        gameState.inProgress = false;
        const winner = remainingPlayers.length === 1 ? remainingPlayers[0] : null;
        io.to(room.id).emit('gameOver', { winner: winner ? winner.id : null });
        if (room.loop) { clearInterval(room.loop); room.loop = null; }
        setTimeout(() => {
            console.log(`Disbanding room ${room.id} after 5 seconds.`);
            const clientsInRoom = io.sockets.adapter.rooms.get(room.id);
            if (clientsInRoom) {
                clientsInRoom.forEach(clientId => {
                    const clientSocket = io.sockets.sockets.get(clientId);
                    if (clientSocket) {
                        clientSocket.emit('forceLobbyReturn');
                        clientSocket.leave(room.id);
                    }
                });
            }
            delete gameRooms[room.id];
            io.emit('roomListUpdate', getRoomInfo());
        }, 5000);
    }
    const hasUpdates = updates.players.length > 0 || updates.newBombs.length > 0 || updates.newExplosions.length > 0 || updates.explodedBombIds.length > 0 || updates.expiredExplosionIds.length > 0 || updates.destroyedBrickIndices.length > 0 || updates.newPowerups.length > 0 || updates.collectedPowerupIndices.length > 0 || updates.killedPlayerIds.length > 0 || updates.trappedPlayerIds.length > 0;
    if (hasUpdates) io.to(room.id).emit('gameStateUpdate', updates);
}

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server listening on port ${PORT}`));