const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

// --- 获取所有需要的 DOM 元素 ---
const nameEntryContainer = document.getElementById('name-entry-container');
const playerNameInput = document.getElementById('player-name-input');
const submitNameBtn = document.getElementById('submit-name-btn');
const preGameWrapper = document.getElementById('pre-game-wrapper');
const lobbyContainer = document.getElementById('lobby-container');
const roomContainer = document.getElementById('room-container');
const mainLayout = document.querySelector('.main-layout');
const createRoomBtn = document.getElementById('create-room-btn');
const roomNameInput = document.getElementById('room-name-input');
const roomList = document.getElementById('room-list');
const roomTitle = document.getElementById('room-title');
const playerList = document.getElementById('player-list');
const startGameBtn = document.getElementById('start-game-btn');
const leaveRoomBtn = document.getElementById('leave-room-btn');
const gameOverScreen = document.getElementById('game-over-screen');
const BOMB_STAT = document.getElementById('bomb-stat');
const POWER_STAT = document.getElementById('power-stat');
const SPEED_STAT = document.getElementById('speed-stat');
const backgroundMusic = document.getElementById('background-music');


// --- 常量与全局变量定义 ---
const GRID_SIZE = 40;
canvas.width = 19 * GRID_SIZE;
canvas.height = 15 * GRID_SIZE;

const PALETTE = {
    PLAYER_HEAD: '#feca57', PLAYER_FACE: '#222f3e', WALL: '#54a0ff',
    WALL_SHADOW: '#2e86de', BRICK: '#1dd1a1', BRICK_SHADOW: '#10ac84',
    BOMB: '#ff6b6b', BOMB_HIGHLIGHT: '#ff9a9a', EXPLOSION: ['#ffffff', '#ffffff'],
    BOMB_UP: '#feca57', POWER_UP: '#ff6b6b', SHOES: '#54a0ff', GROUND: '#48dbfb'
};

const socket = io();
let gameState = {};
let keysPressed = {};
let myPlayerId = null;
let animationFrameId; // 用于控制游戏循环

// --- OPTIMIZATION: 离屏Canvas用于缓存静态背景和砖块 ---
const backgroundCanvas = document.createElement('canvas');
backgroundCanvas.width = canvas.width;
backgroundCanvas.height = canvas.height;
const backgroundCtx = backgroundCanvas.getContext('2d');

const bricksCanvas = document.createElement('canvas');
bricksCanvas.width = canvas.width;
bricksCanvas.height = canvas.height;
const bricksCtx = bricksCanvas.getContext('2d');

// --- NEW (OPTIMIZATION): 离屏Canvas用于缓存玩家雪碧图 ---
const playerSpritesCanvas = document.createElement('canvas');
const playerSpritesCtx = playerSpritesCanvas.getContext('2d');
const spriteMap = {}; // 存储 {color: sprite_Y_offset}
const SPRITE_WIDTH = GRID_SIZE;
const SPRITE_HEIGHT = GRID_SIZE;
const DIRECTIONS_ORDER = ['down', 'up', 'left', 'right'];

// --- NEW (NETWORK OPTIMIZATION): 用于解压服务器数据的映射 ---
const directionMap = ['down', 'up', 'left', 'right'];

// --- NEW: 客户端时钟同步模块 ---
const clientTime = (() => {
    let serverTime = 0;
    let localTime = 0;
    let timeDifference = 0;

    function sync(serverTimestamp) {
        serverTime = serverTimestamp;
        localTime = Date.now();
        timeDifference = serverTime - localTime;
    }

    // 提供一个平滑、持续推进的估算服务器时间
    function getEstimatedServerTime() {
        return Date.now() + timeDifference;
    }

    return { sync, getEstimatedServerTime };
})();


// --- UI 逻辑: 名字输入, 大厅, 房间 ---
function resetToLobbyView() {
    // 隱藏遊戲主介面和遊戲結束畫面
    mainLayout.classList.add('hidden');
    gameOverScreen.classList.add('hidden');
    gameOverScreen.classList.remove('visible'); // 確保移除 visible class

    // 顯示遊戲前的容器
    preGameWrapper.classList.remove('hidden');

    // 在容器內部，確保顯示的是大廳，而不是房間等待介面
    lobbyContainer.classList.remove('hidden');
    roomContainer.classList.add('hidden');
}

submitNameBtn.addEventListener('click', () => {
    if (backgroundMusic) {
        backgroundMusic.play().then(() => {
            backgroundMusic.pause(); // 播放后立即暂停，等待游戏开始时再真正播放
        }).catch(e => {
            console.log("Audio unlock failed on first interaction.", e);
        });
    }

    const playerName = playerNameInput.value.trim();
    if (playerName && playerName.length > 0) {
        socket.emit('setPlayerName', { name: playerName });
    }

});

socket.on('nameSetSuccess', () => {
    nameEntryContainer.classList.add('hidden');
    preGameWrapper.classList.remove('hidden');
});

playerNameInput.addEventListener('keyup', (e) => {
    if (e.key === 'Enter') {
        submitNameBtn.click();
    }
});

function updateRoomList(rooms) {
    roomList.innerHTML = '';
    if (rooms.length === 0) {
        roomList.innerHTML = '<li>当前没有房间，快创建一个吧！</li>';
        return;
    }
    rooms.forEach(room => {
        if(room.inProgress) return;
        const li = document.createElement('li');
        li.innerHTML = `<span>${room.name} (${room.playerCount}/4)</span><button class="join-btn" data-room-id="${room.id}">加入</button>`;
        roomList.appendChild(li);
    });
}

createRoomBtn.addEventListener('click', () => {
    const roomName = roomNameInput.value.trim();
    socket.emit('createRoom', { name: roomName });
});
roomList.addEventListener('click', (e) => {
    if (e.target.classList.contains('join-btn')) {
        const roomId = e.target.getAttribute('data-room-id');
        socket.emit('joinRoom', { roomId });
    }
});
startGameBtn.addEventListener('click', () => { socket.emit('startGame'); });
leaveRoomBtn.addEventListener('click', () => { window.location.reload(); });

// --- Socket.IO 事件监听 ---
socket.on('connectionSuccess', (data) => { myPlayerId = data.id; });

socket.on('roomListUpdate', (rooms) => { updateRoomList(rooms); });

socket.on('joinSuccess', (room) => {
    lobbyContainer.classList.add('hidden');
    roomContainer.classList.remove('hidden');
});

socket.on('roomUpdate', (room) => {
    roomTitle.textContent = room.name;
    playerList.innerHTML = '';
    Object.values(room.gameState.players).forEach(player => {
        const li = document.createElement('li');
        const nameSpan = document.createElement('span');
        nameSpan.textContent = player.name;
        nameSpan.style.color = player.color;
        nameSpan.style.textShadow = '1px 1px 2px rgba(0,0,0,0.3)';
        li.appendChild(nameSpan);

        if (player.id === room.hostId) {
            const hostTag = document.createElement('span');
            hostTag.className = 'host-tag';
            hostTag.textContent = '房主';
            li.appendChild(hostTag);
        }
        playerList.appendChild(li);
    });

    if (myPlayerId === room.hostId) {
        startGameBtn.classList.remove('hidden');
    } else {
        startGameBtn.classList.add('hidden');
    }
});

// --- MODIFIED: 调整了 'gameStarted' 内部代码的执行顺序 ---
socket.on('gameStarted', (initialGameState) => {
    // 步骤 1: 隐藏旧UI，显示游戏UI
    preGameWrapper.classList.add('hidden');
    mainLayout.classList.remove('hidden');

    // 步骤 2: **立即**设置游戏状态，这是最关键的一步
    gameState = initialGameState;
    Object.values(gameState.players).forEach(p => {
        p.renderX = p.x;
        p.renderY = p.y;
    });

    // 步骤 3: 初始化其他模块
    clientTime.sync(0);

    // 步骤 4: 基于已设置好的 gameState 进行预渲染
    preRenderPlayerSprites();
    preRenderBackground();
    preRenderBricks();

    if (animationFrameId) cancelAnimationFrame(animationFrameId);
    if (backgroundMusic) {
        backgroundMusic.volume = 0.5;
        backgroundMusic.play().catch(error => {
            console.warn("背景音乐自动播放失败，这通常是浏览器策略导致的。用户需要与页面交互后才能播放声音。", error);
        });
    }

    // 步骤 6: 启动游戏循环
    gameLoop();
});


socket.on('gameStateUpdate', (updates) => {
    if (!gameState.players) return;

    // 关键：同步服务器时间
    clientTime.sync(updates.timestamp);

    // MODIFIED (NETWORK OPTIMIZATION): 更新玩家位置和状态，现在使用数组格式
    if (updates.players) {
        updates.players.forEach(p_update => {
            const player = gameState.players[p_update[0]]; // 索引 0: id
            if (player) {
                player.x = p_update[1]; // 索引 1: x
                player.y = p_update[2]; // 索引 2: y
                player.direction = directionMap[p_update[3]]; // 索引 3: direction
                player.isTrapped = p_update[4] === 1;   // 索引 4: isTrapped

                if (p_update.length > 5) {
                    player.bombLimit = p_update[5];
                    player.explosionRadius = p_update[6];
                    player.speed = p_update[7];
                }
            }
        });
    }

    // 使用唯一ID进行增删
    if (updates.newBombs) {
        const bombWidth = GRID_SIZE;
        const bombHeight = GRID_SIZE;
        updates.newBombs.forEach(b_data => {
            // b_data 是一个数组: [id, x, y, ownerId]
            gameState.bombs.push({
                id: b_data[0],
                x: b_data[1],
                y: b_data[2],
                ownerId: b_data[3],
                width: bombWidth,
                height: bombHeight
            });
        });
    }
    if (updates.explodedBombIds) {
        gameState.bombs = gameState.bombs.filter(b => !updates.explodedBombIds.includes(b.id));
    }
    if (updates.newExplosions) {
        updates.newExplosions.forEach(e_data => {
            gameState.explosions.push({
                id: e_data.id, // 假设服务器仍然发送完整对象，若也压缩则按数组索引取值
                x: e_data.x,
                y: e_data.y,
                startTime: e_data.startTime,
                duration: 400, // 客户端已知常量
                width: GRID_SIZE,
                height: GRID_SIZE
            });
        });
    }
    if (updates.expiredExplosionIds) {
        gameState.explosions = gameState.explosions.filter(e => !updates.expiredExplosionIds.includes(e.id));
    }

    // 移除被销毁的砖块
    if (updates.destroyedBrickIndices) {
        updates.destroyedBrickIndices.sort((a,b) => b-a).forEach(index => {
            const brick = gameState.bricks[index];
            if(brick) {
                bricksCtx.clearRect(brick.x, brick.y, brick.width, brick.height);
                gameState.bricks.splice(index, 1);
            }
        });
    }

    // 添加新道具
    if (updates.newPowerups) {
        const powerupTypeMap = ['bomb_up', 'power_up', 'shoes']; // 与服务器的枚举对应
        updates.newPowerups.forEach(p_data => {
            // p_data 是一个数组: [x, y, type_enum]
            gameState.powerups.push({
                x: p_data[0],
                y: p_data[1],
                type: powerupTypeMap[p_data[2]],
                width: GRID_SIZE,
                height: GRID_SIZE
            });
        });
    }
    // 移除被拾取的道具
    if (updates.collectedPowerupIndices) {
        updates.collectedPowerupIndices.sort((a,b) => b-a).forEach(index => gameState.powerups.splice(index, 1));
    }

    if (updates.killedPlayerIds) {
        updates.killedPlayerIds.forEach(playerId => {
            if (gameState.players[playerId]) {
                // 从客户端的游戏状态中删除这个玩家
                delete gameState.players[playerId];
            }
        });
    }

    // 处理断开连接的玩家
    if(updates.disconnectedPlayerId && gameState.players[updates.disconnectedPlayerId]){
        delete gameState.players[updates.disconnectedPlayerId];
    }
});

socket.on('playerDied', () => {
    gameOverScreen.classList.remove('hidden');
    gameOverScreen.classList.add('visible');
    if (animationFrameId) cancelAnimationFrame(animationFrameId);
});

socket.on('gameOver', (data) => {
    // 暂停音乐并重置播放进度
    if (backgroundMusic) {
        backgroundMusic.pause();
        backgroundMusic.currentTime = 0; // 将播放头重置到开头，以便下次游戏从头开始
    }

    // 停止客户端的游戏循环
    if (animationFrameId) {
        cancelAnimationFrame(animationFrameId);
    }

    const gameOverTitle = gameOverScreen.querySelector('h2');
    const gameOverText = gameOverScreen.querySelector('p');

    // data.winner 中包含了胜利者的 ID
    const winner = gameState.players[data.winner];

    if (winner) {
        // 如果胜利者是自己
        if (data.winner === myPlayerId) {
            gameOverTitle.textContent = "You Win!";
            gameOverTitle.style.color = '#ffc700'; // 使用胜利的颜色
        } else {
            gameOverTitle.textContent = "Game Over";
            gameOverTitle.style.color = '#ff4757'; // 恢复默认的失败颜色
        }
        gameOverText.textContent = `胜利者是: ${winner.name}`;
    } else {
        // 以防万一找不到胜利者信息
        gameOverTitle.textContent = "Game Over";
        gameOverText.textContent = "刷新页面返回大厅";
    }

    // 显示游戏结束画面
    gameOverScreen.classList.remove('hidden');
    gameOverScreen.classList.add('visible');
});

socket.on('forceLobbyReturn', () => {
    // 彈出提示，告知使用者發生了什麼
    alert('游戏结束！正在返回游戏大厅...');
    // 重新整理頁面，將客戶端狀態重置到初始狀態
    resetToLobbyView();
});

// --- 绘图函数 ---

// NEW (OPTIMIZATION): 这是从原 drawPlayer 中提取出的纯绘制逻辑，现在用于绘制雪碧图
function drawPlayerSprite(player, targetCtx) {
    const centerX = player.renderX + player.width / 2;
    const centerY = player.renderY + player.height / 2;
    const w = player.width;
    const h = player.height;

    // --- 基础配色 ---
    const skinColor = '#FDEBD0';
    const hairColor = '#8D6E63';
    const eyeColor = '#4E342E';
    const eyelidColor = skinColor;
    const bombColor = '#42A5F5';
    const costumeColor = player.color;

    // --- 动态生成协调的配色 ---
    const shadeColor = (color, percent) => {
        let f = parseInt(color.slice(1), 16), t = percent < 0 ? 0 : 255, p = percent < 0 ? percent * -1 : percent, R = f >> 16, G = f >> 8 & 0x00FF, B = f & 0x0000FF;
        return "#" + (0x1000000 + (Math.round((t - R) * p) + R) * 0x10000 + (Math.round((t - G) * p) + G) * 0x100 + (Math.round((t - B) * p) + B)).toString(16).slice(1);
    };
    const bellyColor = shadeColor(costumeColor, 0.3);
    const bowColor = shadeColor(costumeColor, -0.4);

    targetCtx.save();

    // 如果被困，先绘制水泡背景
    if (player.isTrapped) {
        const pulse = Math.sin(Date.now() / 200) * 3;
        const bubbleRadius = GRID_SIZE / 1.5 + pulse;
        targetCtx.fillStyle = 'rgba(100, 180, 255, 0.6)';
        targetCtx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
        targetCtx.lineWidth = 4;
        targetCtx.beginPath();
        targetCtx.arc(centerX, centerY, bubbleRadius, 0, Math.PI * 2);
        targetCtx.fill();
        targetCtx.stroke();
    }

    // 定义头部中心点，向上偏移，使其变小后能和身体正确连接
    const headCenterY = centerY - h * 0.1;

    // --- 根据不同方向绘制角色 ---
    switch (player.direction) {
        case 'up':
            // 身体
            targetCtx.fillStyle = costumeColor;
            targetCtx.beginPath();
            targetCtx.ellipse(centerX, centerY + h * 0.2, w * 0.4, h * 0.3, 0, 0, Math.PI * 2);
            targetCtx.fill();

            // *** FIX: 补上向上走时的手臂 ***
            targetCtx.beginPath(); // 左手
            targetCtx.ellipse(centerX - w * 0.4, centerY + h * 0.18, w * 0.12, h * 0.12, 0, 0, Math.PI * 2);
            targetCtx.fill();
            targetCtx.beginPath(); // 右手
            targetCtx.ellipse(centerX + w * 0.4, centerY + h * 0.18, w * 0.12, h * 0.12, 0, 0, Math.PI * 2);
            targetCtx.fill();

            // 绘制头部 (后脑勺) - 尺寸已缩小
            targetCtx.fillStyle = costumeColor; targetCtx.beginPath(); targetCtx.ellipse(centerX, headCenterY, w * 0.38, h * 0.41, 0, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = bombColor; targetCtx.beginPath(); targetCtx.arc(centerX, headCenterY - h * 0.18, w * 0.17, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = '#90CAF9'; targetCtx.beginPath(); targetCtx.arc(centerX, headCenterY - h * 0.22, w * 0.08, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = costumeColor; targetCtx.beginPath(); targetCtx.arc(centerX, headCenterY - h * 0.1, w * 0.34, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.beginPath(); targetCtx.arc(centerX - w * 0.3, headCenterY - h * 0.28, w * 0.15, 0, Math.PI * 2); targetCtx.arc(centerX + w * 0.3, headCenterY - h * 0.28, w * 0.15, 0, Math.PI * 2); targetCtx.fill();
            break;

        case 'left':
        case 'right':
            const dir = (player.direction === 'left' ? -1 : 1);
            // 身体和四肢 (侧面)
            targetCtx.fillStyle = costumeColor;
            // [修改] 调整身体椭圆的X、Y坐标，使其更居中、更靠上，修正弯腰姿势
            targetCtx.beginPath(); targetCtx.ellipse(centerX, centerY + h * 0.2, w * 0.25, h * 0.35, 0, 0, Math.PI * 2); targetCtx.fill();
            // [修改] 调整脚的位置以匹配新身体
            targetCtx.beginPath(); targetCtx.ellipse(centerX, centerY + h * 0.5, w * 0.15, h * 0.1, 0, 0, Math.PI * 2); targetCtx.fill();
            // [修改] 调整手臂的位置以匹配新身体
            targetCtx.beginPath(); targetCtx.ellipse(centerX + dir * w * 0.15, centerY + h * 0.15, w * 0.1, h * 0.2, 0, 0, Math.PI * 2); targetCtx.fill();

            // 绘制头部 (侧面) - 尺寸已缩小
            targetCtx.fillStyle = costumeColor; targetCtx.beginPath(); targetCtx.ellipse(centerX, headCenterY, w * 0.38, h * 0.41, 0, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = bombColor; targetCtx.beginPath(); targetCtx.arc(centerX - dir * w * 0.22, headCenterY - h * 0.18, w * 0.17, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = '#90CAF9'; targetCtx.beginPath(); targetCtx.arc(centerX - dir * w * 0.22, headCenterY - h * 0.22, w * 0.08, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = costumeColor; targetCtx.beginPath(); targetCtx.arc(centerX + dir * w * 0.05, headCenterY - h * 0.1, w * 0.34, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.beginPath(); targetCtx.arc(centerX, headCenterY - h * 0.32, w * 0.15, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = skinColor; targetCtx.beginPath(); targetCtx.arc(centerX + dir * w * 0.13, headCenterY, w * 0.24, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = eyelidColor; targetCtx.beginPath(); targetCtx.ellipse(centerX + dir * w * 0.17, headCenterY, w * 0.13, w * 0.15, 0, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = eyeColor; targetCtx.beginPath(); targetCtx.ellipse(centerX + dir * w * 0.17, headCenterY, w * 0.1, w * 0.12, 0, 0, Math.PI * 2); targetCtx.fill();
            break;

        case 'down':
        default:
            // 身体和四肢 (正面)
            targetCtx.fillStyle = costumeColor;
            targetCtx.beginPath(); targetCtx.ellipse(centerX, centerY + h * 0.18, w * 0.4, h * 0.28, 0, 0, Math.PI * 2); targetCtx.fill(); // body
            targetCtx.beginPath(); targetCtx.ellipse(centerX - w * 0.2, centerY + h * 0.4, w * 0.15, h * 0.15, 0, 0, Math.PI * 2); targetCtx.fill(); // left foot
            targetCtx.beginPath(); targetCtx.ellipse(centerX + w * 0.2, centerY + h * 0.4, w * 0.15, h * 0.15, 0, 0, Math.PI * 2); targetCtx.fill(); // right foot
            targetCtx.beginPath(); targetCtx.ellipse(centerX - w * 0.4, centerY + h * 0.18, w * 0.12, h * 0.12, 0, 0, Math.PI * 2); targetCtx.fill(); // left hand
            targetCtx.beginPath(); targetCtx.ellipse(centerX + w * 0.4, centerY + h * 0.18, w * 0.12, h * 0.12, 0, 0, Math.PI * 2); targetCtx.fill(); // right hand

            // 绘制头部 (正面) - 尺寸已缩小
            targetCtx.fillStyle = costumeColor; targetCtx.beginPath(); targetCtx.ellipse(centerX, headCenterY, w * 0.38, h * 0.41, 0, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = bellyColor; targetCtx.beginPath(); targetCtx.ellipse(centerX, centerY + h * 0.08, w * 0.22, h * 0.26, 0, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = costumeColor; targetCtx.beginPath(); targetCtx.arc(centerX, headCenterY - h * 0.1, w * 0.34, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.beginPath(); targetCtx.arc(centerX - w * 0.3, headCenterY - h * 0.28, w * 0.15, 0, Math.PI * 2); targetCtx.arc(centerX + w * 0.3, headCenterY - h * 0.28, w * 0.15, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = skinColor; targetCtx.beginPath(); targetCtx.arc(centerX, headCenterY, w * 0.26, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = hairColor; targetCtx.beginPath(); targetCtx.arc(centerX, headCenterY - h * 0.15, w * 0.22, 0, Math.PI); targetCtx.fill();
            const eyeX1 = centerX - w * 0.12; const eyeX2 = centerX + w * 0.12; const eyeY = headCenterY;
            targetCtx.fillStyle = eyelidColor; targetCtx.beginPath(); targetCtx.ellipse(eyeX1, eyeY, w * 0.09, w * 0.13, 0, 0, Math.PI * 2); targetCtx.fill(); targetCtx.beginPath(); targetCtx.ellipse(eyeX2, eyeY, w * 0.09, w * 0.13, 0, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = eyeColor; targetCtx.beginPath(); targetCtx.ellipse(eyeX1, eyeY, w * 0.07, w * 0.1, 0, 0, Math.PI * 2); targetCtx.fill(); targetCtx.beginPath(); targetCtx.ellipse(eyeX2, eyeY, w * 0.07, w * 0.1, 0, 0, Math.PI * 2); targetCtx.fill();
            targetCtx.fillStyle = bowColor; targetCtx.beginPath(); targetCtx.moveTo(centerX, centerY + h * 0.27); targetCtx.lineTo(centerX - w * 0.17, centerY + h * 0.17); targetCtx.lineTo(centerX - w * 0.17, centerY + h * 0.37); targetCtx.closePath(); targetCtx.fill();
            targetCtx.beginPath(); targetCtx.moveTo(centerX, centerY + h * 0.27); targetCtx.lineTo(centerX + w * 0.17, centerY + h * 0.17); targetCtx.lineTo(centerX + w * 0.17, centerY + h * 0.37); targetCtx.closePath(); targetCtx.fill();
            break;
    }
    targetCtx.restore();
}

// MODIFIED (OPTIMIZATION): 重构 drawPlayer 函数，使其使用雪碧图
function drawPlayer(player) {
    // 1. 绘制被困的水泡（动态效果，无法预渲染）
    if (player.isTrapped) {
        const centerX = player.renderX + player.width / 2;
        const centerY = player.renderY + player.height / 2;
        const pulse = Math.sin(Date.now() / 200) * 3;
        const bubbleRadius = GRID_SIZE / 1.5 + pulse;
        ctx.fillStyle = 'rgba(100, 180, 255, 0.6)';
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(centerX, centerY, bubbleRadius, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }

    // 2. 从雪碧图中绘制玩家图像
    const colorY = spriteMap[player.color];
    const directionX = DIRECTIONS_ORDER.indexOf(player.direction) * SPRITE_WIDTH;

    if (colorY !== undefined && directionX !== -1) {
        ctx.drawImage(
            playerSpritesCanvas,   // 源Canvas是雪碧图
            directionX,            // 从雪碧图上裁剪的X位置
            colorY,                // 从雪碧图上裁剪的Y位置
            SPRITE_WIDTH,          // 裁剪的宽度
            SPRITE_HEIGHT,         // 裁剪的高度
            player.renderX,        // 在主Canvas上绘制的X位置
            player.renderY,        // 在主Canvas上绘制的Y位置
            player.width,          // 在主Canvas上绘制的宽度
            player.height          // 在主Canvas上绘制的高度
        );
    } else {
        // Fallback: 如果雪碧图没找到，可以用原始方法绘制以防出错
        drawPlayerSprite(player, ctx);
    }
}


function drawWall(wall, targetCtx = ctx) { targetCtx.fillStyle = PALETTE.WALL_SHADOW; targetCtx.fillRect(wall.x, wall.y, wall.width, wall.height); targetCtx.fillStyle = PALETTE.WALL; targetCtx.fillRect(wall.x + 4, wall.y + 4, wall.width - 8, wall.height - 8); }
function drawBrick(brick, targetCtx = ctx) { targetCtx.fillStyle = PALETTE.BRICK_SHADOW; targetCtx.fillRect(brick.x, brick.y, brick.width, brick.height); targetCtx.fillStyle = PALETTE.BRICK; targetCtx.fillRect(brick.x, brick.y, brick.width - 4, brick.height - 4); }
function drawBomb(bomb) { const centerX = bomb.x + GRID_SIZE / 2, centerY = bomb.y + GRID_SIZE / 2; const pulse = Math.sin(Date.now() / 100) * 2 + (GRID_SIZE / 2 - 6); ctx.fillStyle = PALETTE.BOMB; ctx.beginPath(); ctx.arc(centerX, centerY, pulse, 0, Math.PI * 2); ctx.fill(); }

function drawExplosion(exp) {
    const progress = (clientTime.getEstimatedServerTime() - exp.startTime) / exp.duration;
    if (progress < 0 || progress > 1) return;

    const centerX = exp.x + GRID_SIZE / 2; const centerY = exp.y + GRID_SIZE / 2;
    const sineProgress = Math.sin(progress * Math.PI);
    const shockwaveRadius = (GRID_SIZE / 2) * progress;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)'; ctx.lineWidth = 3; ctx.globalAlpha = 1 - progress;
    ctx.beginPath(); ctx.arc(centerX, centerY, shockwaveRadius, 0, Math.PI * 2); ctx.stroke();
    ctx.globalAlpha = 1.0;
    const mainBlastRadius = (GRID_SIZE / 1.8) * sineProgress;
    ctx.fillStyle = PALETTE.EXPLOSION[0]; ctx.globalAlpha = sineProgress * 0.9;
    ctx.beginPath(); ctx.arc(centerX, centerY, mainBlastRadius, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1.0;
    const coreRadius = (GRID_SIZE / 3) * sineProgress;
    ctx.fillStyle = PALETTE.EXPLOSION[1]; ctx.globalAlpha = sineProgress;
    ctx.beginPath(); ctx.arc(centerX, centerY, coreRadius, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1.0;
}

function drawPowerup(powerup) {
    const centerX = powerup.x + GRID_SIZE / 2; const centerY = powerup.y + GRID_SIZE / 2;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.8)'; ctx.beginPath(); ctx.arc(centerX, centerY, GRID_SIZE / 2 - 2, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.2)'; ctx.lineWidth = 1; ctx.stroke();
    if (powerup.type === 'bomb_up') { ctx.fillStyle = PALETTE.BOMB_UP; ctx.font = 'bold 24px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('B', centerX, centerY); }
    else if (powerup.type === 'power_up') { ctx.strokeStyle = '#2c3e50'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(centerX - 10, centerY + 12); ctx.lineTo(centerX - 4, centerY - 4); ctx.lineTo(centerX + 4, centerY - 4); ctx.lineTo(centerX + 10, centerY + 12); ctx.closePath(); ctx.fillStyle = 'rgba(200, 220, 255, 0.7)'; ctx.fill(); ctx.stroke(); ctx.fillStyle = PALETTE.POWER_UP; ctx.beginPath(); ctx.moveTo(centerX - 8, centerY + 10); ctx.lineTo(centerX - 2.5, centerY); ctx.lineTo(centerX + 2.5, centerY); ctx.lineTo(centerX + 8, centerY + 10); ctx.closePath(); ctx.fill(); ctx.fillStyle = 'rgba(200, 220, 255, 0.7)'; ctx.fillRect(centerX - 4, centerY - 10, 8, 6); ctx.strokeRect(centerX - 4, centerY - 10, 8, 6); ctx.fillRect(centerX - 6, centerY - 13, 12, 3); ctx.strokeRect(centerX - 6, centerY - 13, 12, 3); ctx.fillStyle = 'rgba(255, 255, 255, 0.8)'; ctx.beginPath(); ctx.arc(centerX, centerY + 5, 2, 0, Math.PI * 2); ctx.fill(); ctx.beginPath(); ctx.arc(centerX - 4, centerY + 8, 1, 0, Math.PI * 2); ctx.fill(); }
    else if (powerup.type === 'shoes') { ctx.strokeStyle = '#2c3e50'; ctx.lineWidth = 2; ctx.fillStyle = PALETTE.SHOES; ctx.beginPath(); ctx.moveTo(centerX - 13, centerY - 10); ctx.lineTo(centerX - 13, centerY + 5); ctx.quadraticCurveTo(centerX - 13, centerY + 8, centerX - 10, centerY + 8); ctx.lineTo(centerX + 8, centerY + 8); ctx.quadraticCurveTo(centerX + 14, centerY + 8, centerX + 14, centerY + 2); ctx.lineTo(centerX + 14, centerY - 4); ctx.lineTo(centerX + 5, centerY - 10); ctx.closePath(); ctx.fill(); ctx.stroke(); ctx.strokeStyle = 'white'; ctx.lineWidth = 1.5; for(let i=0; i<3; i++) { ctx.beginPath(); ctx.moveTo(centerX + 6 - i*3, centerY - 9); ctx.lineTo(centerX + 9 - i*3, centerY - 3); ctx.stroke(); } ctx.strokeStyle = '#2c3e50'; ctx.lineWidth = 1; for(let i=0; i<4; i++) { const wheelX = centerX - 9 + i * 6; ctx.fillStyle = 'white'; ctx.beginPath(); ctx.arc(wheelX, centerY + 11, 3, 0, Math.PI * 2); ctx.fill(); ctx.stroke(); ctx.fillStyle = '#888'; ctx.beginPath(); ctx.arc(wheelX, centerY + 11, 1, 0, Math.PI * 2); ctx.fill(); } }
}

// --- 预渲染函数 ---
// NEW (OPTIMIZATION): 预渲染玩家雪碧图的函数
function preRenderPlayerSprites() {
    const players = Object.values(gameState.players);
    const uniqueColors = [...new Set(players.map(p => p.color))];

    playerSpritesCanvas.width = SPRITE_WIDTH * DIRECTIONS_ORDER.length;
    playerSpritesCanvas.height = SPRITE_HEIGHT * uniqueColors.length;

    uniqueColors.forEach((color, colorIndex) => {
        // 记录下这个颜色对应的雪碧图Y轴位置
        spriteMap[color] = colorIndex * SPRITE_HEIGHT;

        DIRECTIONS_ORDER.forEach((direction, dirIndex) => {
            // 在雪碧图的指定位置绘制一个玩家
            const spriteX = dirIndex * SPRITE_WIDTH;
            const spriteY = colorIndex * SPRITE_HEIGHT;

            // 这是一个临时的 "player" 对象，用于传递给绘图函数
            const tempPlayer = {
                renderX: spriteX, renderY: spriteY,
                width: SPRITE_WIDTH, height: SPRITE_HEIGHT,
                color: color, direction: direction, isTrapped: false
            };

            // 调用原始的绘图逻辑，但目标是我们的雪碧图Canvas
            drawPlayerSprite(tempPlayer, playerSpritesCtx);
        });
    });
}

function preRenderBackground() {
    backgroundCtx.fillStyle = PALETTE.GROUND;
    backgroundCtx.fillRect(0, 0, canvas.width, canvas.height);
    if (gameState.walls) gameState.walls.forEach(wall => drawWall(wall, backgroundCtx));
}
function preRenderBricks() {
    bricksCtx.clearRect(0, 0, canvas.width, canvas.height);
    if (gameState.bricks) gameState.bricks.forEach(brick => drawBrick(brick, bricksCtx));
}

let lastStats = {};
// --- 主绘制函数 ---
function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!gameState || !gameState.walls) return;

    // 分层绘制
    ctx.drawImage(backgroundCanvas, 0, 0);
    ctx.drawImage(bricksCanvas, 0, 0);

    // 绘制动态对象
    gameState.powerups.forEach(drawPowerup);
    gameState.bombs.forEach(drawBomb);
    gameState.explosions.forEach(drawExplosion);
    Object.values(gameState.players).forEach(drawPlayer);

    // 只在数值变化时更新DOM
    const myPlayer = gameState.players[myPlayerId];
    if (myPlayer) {
        if (lastStats.bomb !== myPlayer.bombLimit) { BOMB_STAT.textContent = myPlayer.bombLimit; lastStats.bomb = myPlayer.bombLimit; }
        if (lastStats.power !== myPlayer.explosionRadius) { POWER_STAT.textContent = myPlayer.explosionRadius; lastStats.power = myPlayer.explosionRadius; }
        if (lastStats.speed !== myPlayer.speed) { SPEED_STAT.textContent = myPlayer.speed; lastStats.speed = myPlayer.speed; }
    }
}

// --- 游戏循环 ---
function gameLoop() {
    socket.emit('playerInput', keysPressed);

    // 平滑插值更新渲染位置
    if (gameState.players) {
        for (const player of Object.values(gameState.players)) {
            const lerpFactor = 0.3; // 插值因子，越大越快跟上目标
            player.renderX += (player.x - player.renderX) * lerpFactor;
            player.renderY += (player.y - player.renderY) * lerpFactor;
        }
    }

    draw();
    animationFrameId = requestAnimationFrame(gameLoop);
}

// --- 键盘事件监听 ---
window.addEventListener('keydown', e => {
    const gameKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '];
    if (gameKeys.includes(e.key)) e.preventDefault();
    keysPressed[e.key] = true;
    if (e.key === ' ') socket.emit('placeBomb');
});
window.addEventListener('keyup', e => {
    const gameKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '];
    if (gameKeys.includes(e.key)) e.preventDefault();
    keysPressed[e.key] = false;
});