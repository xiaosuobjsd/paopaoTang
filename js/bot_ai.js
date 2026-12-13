// js/bot_ai.js

class Node {
    constructor(parent = null, position = null) {
        this.parent = parent; this.position = position;
        this.g = 0; this.h = 0; this.f = 0;
    }
    equals(other) {
        return this.position.x === other.position.x && this.position.y === other.position.y;
    }
}

class BotAI {
    constructor(constants) {
        this.GRID_SIZE = constants.GRID_SIZE;
        this.ROWS = constants.ROWS;
        this.COLS = constants.COLS;
        // --- 修复: 增加安全系数，让机器人行动更保守 ---
        this.TIME_SAFETY_BUFFER = 1.5;
        this.SERVER_TICK_RATE = 30;
    }

    // --- 辅助函数 ---
    getTimePerCell(bot) {
        if (!bot || !bot.speed || bot.speed <= 0) return 1000;
        return (this.GRID_SIZE / bot.speed) * (1000 / this.SERVER_TICK_RATE);
    }
    getGridPos(entity) {
        return { x: Math.round(entity.x / this.GRID_SIZE), y: Math.round(entity.y / this.GRID_SIZE) };
    }
    buildStaticGrid(gameState) {
        const grid = Array(this.ROWS).fill(null).map(() => Array(this.COLS).fill(0));
        gameState.walls.forEach(w => { const pos = this.getGridPos(w); if(grid[pos.y]) grid[pos.y][pos.x] = 1; });
        gameState.bricks.forEach(b => { const pos = this.getGridPos(b); if(grid[pos.y]) grid[pos.y][pos.x] = 2; });
        return grid;
    }

    // --- 新增函数: 创建逃生路线图 ---
    createEscapeRouteMap(grid) {
        const escapeMap = Array(this.ROWS).fill(null).map(() => Array(this.COLS).fill(0));
        const directions = [{ x: 0, y: 1 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: -1, y: 0 }];

        for (let y = 0; y < this.ROWS; y++) {
            for (let x = 0; x < this.COLS; x++) {
                // 如果当前位置是障碍物，则没有出口
                if (grid[y][x] !== 0) {
                    escapeMap[y][x] = 0;
                    continue;
                }

                let escapeRoutes = 0;
                for (const dir of directions) {
                    const checkX = x + dir.x;
                    const checkY = y + dir.y;

                    // 检查邻居是否在边界内且不是障碍物
                    if (checkX >= 0 && checkX < this.COLS && checkY >= 0 && checkY < this.ROWS && grid[checkY][checkX] === 0) {
                        escapeRoutes++;
                    }
                }
                escapeMap[y][x] = escapeRoutes;
            }
        }
        return escapeMap;
    }

    getClosestHumanPlayer(bot, gameState) {
        const humanPlayers = Object.values(gameState.players).filter(p => !p.isBot && !p.isTrapped);
        if (humanPlayers.length === 0) return null;
        let closestPlayer = null;
        let minDistance = Infinity;
        const botPos = this.getGridPos(bot);
        for (const player of humanPlayers) {
            const playerPos = this.getGridPos(player);
            const distance = Math.abs(botPos.x - playerPos.x) + Math.abs(botPos.y - playerPos.y);
            if (distance < minDistance) {
                minDistance = distance;
                closestPlayer = player;
            }
        }
        return closestPlayer;
    }

    isBombPlacementUseful(bombPos, radius, grid) {
        const directions = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];
        for (const dir of directions) {
            for (let i = 1; i <= radius; i++) {
                const checkX = bombPos.x + dir.x * i;
                const checkY = bombPos.y + dir.y * i;
                if (checkX < 0 || checkX >= this.COLS || checkY < 0 || checkY >= this.ROWS) break;
                const cellType = grid[checkY][checkX];
                if (cellType === 2) return true;
                if (cellType === 1) break;
            }
        }
        return false;
    }

    decideAction(bot, gameState, serverTime) {
        const botPos = this.getGridPos(bot);
        const staticGrid = this.buildStaticGrid(gameState);
        const dangerMap = this.buildDangerMap(gameState, staticGrid, serverTime);
        const humanPlayer = this.getClosestHumanPlayer(bot, gameState);

        // --- 集成: 在决策开始时就生成逃生图 ---
        const escapeRouteMap = this.createEscapeRouteMap(staticGrid);

        // --- 修复：处理无路可逃的情况 ---
        if (dangerMap[botPos.y][botPos.x] < Infinity) {
            const safePath = this.findPathToSafety(bot, botPos, staticGrid, dangerMap);
            // 如果能找到安全路径，就逃跑
            if (safePath) {
                return { type: 'move', path: safePath.slice(1) };
            } else {
                // 如果找不到安全路径（被困住了），则原地等待，不要执行后续的攻击逻辑
                return { type: 'wait' };
            }
        }

        if (!humanPlayer) {
            bot.ai.strategy = 'FALLBACK';
        }

        switch (bot.ai.strategy) {
            case 'SEEK_AND_DESTROY':
                // --- 传递新地图 ---
                return this.handleSeekAndDestroy(bot, botPos, staticGrid, dangerMap, escapeRouteMap, humanPlayer, gameState, serverTime);
            case 'FALLBACK':
            default:
                // --- 传递新地图 ---
                return this.handleFallback(bot, gameState, staticGrid, dangerMap, escapeRouteMap, serverTime);
        }
    }

    handleSeekAndDestroy(bot, botPos, staticGrid, dangerMap, escapeRouteMap, targetPlayer, gameState, serverTime) {
        if (!targetPlayer) {
            return this.handleFallback(bot, gameState, staticGrid, dangerMap, escapeRouteMap, serverTime);
        }

        // --- 传递新地图 ---
        const pathToPlayer = this.findPathAStar(bot, botPos, this.getGridPos(targetPlayer), staticGrid, dangerMap, escapeRouteMap);

        if (pathToPlayer && pathToPlayer.length > 1) {
            return { type: 'move', path: pathToPlayer.slice(1) };
        }

        // --- 传递新地图 ---
        const breakBrickAction = this.planBreakBrick(bot, gameState, staticGrid, dangerMap, escapeRouteMap, serverTime);
        if (breakBrickAction) {
            return breakBrickAction;
        }

        return this.handleFallback(bot, gameState, staticGrid, dangerMap, escapeRouteMap, serverTime);
    }

    handleFallback(bot, gameState, staticGrid, dangerMap, escapeRouteMap, serverTime) {
        if (gameState.powerups.length > 0) {
            // --- 传递新地图 ---
            const powerupPath = this.findBestPowerup(bot, gameState, staticGrid, dangerMap, escapeRouteMap);
            if (powerupPath) return { type: 'move', path: powerupPath };
        }
        // --- 传递新地图 ---
        const breakBrickAction = this.planBreakBrick(bot, gameState, staticGrid, dangerMap, escapeRouteMap, serverTime);
        if (breakBrickAction) return breakBrickAction;
        return { type: 'wait' };
    }

    buildDangerMap(gameState, staticGrid, serverTime) {
        const dangerMap = Array(this.ROWS).fill(null).map(() => Array(this.COLS).fill(Infinity));

        if (gameState.bombs) {
            for (const bomb of gameState.bombs) {
                const explosionTime = Math.max(0, bomb.timer - (serverTime - bomb.creationTime));
                const bombPos = this.getGridPos(bomb);
                const updateDanger = (x, y) => {
                    if (dangerMap[y] && dangerMap[y][x] > explosionTime) {
                        dangerMap[y][x] = explosionTime;
                    }
                };
                updateDanger(bombPos.x, bombPos.y);
                const directions = [{ x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 }];
                for (const dir of directions) {
                    for (let i = 1; i <= bomb.radius; i++) {
                        const x = bombPos.x + dir.x * i; const y = bombPos.y + dir.y * i;
                        if (x < 0 || x >= this.COLS || y < 0 || y >= this.ROWS || staticGrid[y][x] === 1) break;
                        updateDanger(x, y);
                        if (staticGrid[y][x] === 2) break;
                    }
                }
            }
        }

        if (gameState.explosions) {
            for (const exp of gameState.explosions) {
                const remainingDuration = Math.max(0, (exp.startTime + exp.duration) - serverTime);
                if (remainingDuration > 0) {
                    const expPos = this.getGridPos(exp);
                    if (dangerMap[expPos.y] && dangerMap[expPos.y][expPos.x]) {
                        dangerMap[expPos.y][expPos.x] = Math.min(dangerMap[expPos.y][expPos.x], remainingDuration);
                    }
                }
            }
        }

        return dangerMap;
    }

    findPathToSafety(bot, startPos, grid, dangerMap) {
        const queue = [[startPos, [startPos], 0]];
        const visited = new Set([`${startPos.x},${startPos.y}`]);
        const directions = [{ x: 0, y: 1 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: -1, y: 0 }];
        const timePerCell = this.getTimePerCell(bot);
        while (queue.length > 0) {
            const [currentPos, path, currentTime] = queue.shift();
            if (dangerMap[currentPos.y][currentPos.x] === Infinity) return path;
            for (const dir of directions) {
                const nextPos = { x: currentPos.x + dir.x, y: currentPos.y + dir.y };
                const key = `${nextPos.x},${nextPos.y}`;
                if (nextPos.x < 0 || nextPos.x >= this.COLS || nextPos.y < 0 || nextPos.y >= this.ROWS || grid[nextPos.y][nextPos.x] !== 0 || visited.has(key)) continue;
                const nextTime = currentTime + (timePerCell * this.TIME_SAFETY_BUFFER);
                if (nextTime < dangerMap[nextPos.y][nextPos.x]) {
                    visited.add(key);
                    queue.push([nextPos, [...path, nextPos], nextTime]);
                }
            }
        }
        return null;
    }

    // --- 核心修改: 让A*算法考虑逃生路线 ---
    findPathAStar(bot, startPos, endPos, grid, dangerMap, escapeRouteMap) {
        const startNode = new Node(null, startPos); const endNode = new Node(null, endPos);
        let openList = [startNode]; let closedList = new Set();
        const timePerCell = this.getTimePerCell(bot);
        while (openList.length > 0) {
            openList.sort((a, b) => a.f - b.f);
            const currentNode = openList.shift();
            closedList.add(`${currentNode.position.x},${currentNode.position.y}`);
            if (currentNode.equals(endNode)) { let path = []; let current = currentNode; while (current) { path.push(current.position); current = current.parent; } return path.reverse(); }
            const directions = [{ x: 0, y: -1 }, { x: 0, y: 1 }, { x: -1, y: 0 }, { x: 1, y: 0 }];
            for (const move of directions) {
                const nodePosition = { x: currentNode.position.x + move.x, y: currentNode.position.y + move.y };
                if (nodePosition.x < 0 || nodePosition.x >= this.COLS || nodePosition.y < 0 || nodePosition.y >= this.ROWS || grid[nodePosition.y][nodePosition.x] !== 0 || closedList.has(`${nodePosition.x},${nodePosition.y}`)) continue;

                const child = new Node(currentNode, nodePosition);

                // --- 惩罚机制: 根据逃生路线数量计算移动成本 ---
                const escapeCount = escapeRouteMap[child.position.y][child.position.x];
                let movementCost = 1; // 默认成本
                if (escapeCount === 1) {
                    movementCost = 15; // 进入死胡同的成本极高
                } else if (escapeCount === 2) {
                    movementCost = 3; // 进入长廊的成本较高
                }

                child.g = currentNode.g + movementCost; // 使用新的移动成本

                const travelTime = (pathLength(child) * timePerCell) * this.TIME_SAFETY_BUFFER; // 使用一个辅助函数计算路径长度
                if (travelTime >= dangerMap[child.position.y][child.position.x]) continue;

                child.h = Math.abs(child.position.x - endNode.position.x) + Math.abs(child.position.y - endNode.position.y);
                child.f = child.g + child.h;

                if (openList.some(openNode => child.equals(openNode) && child.g >= openNode.g)) continue;
                openList.push(child);
            }
        }

        // 辅助函数，用于计算节点的路径长度
        function pathLength(node) {
            let length = 0;
            let current = node;
            while(current.parent) {
                length++;
                current = current.parent;
            }
            return length;
        }

        return null;
    }

    planBreakBrick(bot, gameState, staticGrid, dangerMap, escapeRouteMap, serverTime) {
        const botPos = this.getGridPos(bot);
        if (bot.bombsPlaced >= bot.bombLimit) return null;

        let candidateSpots = [];
        for (const brick of gameState.bricks) {
            const brickPos = this.getGridPos(brick);
            const directions = [{ x: 0, y: 1 }, { x: 0, y: -1 }, { x: 1, y: 0 }, { x: -1, y: 0 }];
            for (const dir of directions) {
                const placementPos = { x: brickPos.x + dir.x, y: brickPos.y + dir.y };
                if (placementPos.x > 0 && placementPos.x < this.COLS - 1 && placementPos.y > 0 && placementPos.y < this.ROWS - 1 && staticGrid[placementPos.y][placementPos.x] === 0 && dangerMap[placementPos.y][placementPos.x] === Infinity) {
                    if (this.isBombPlacementUseful(placementPos, bot.explosionRadius, staticGrid)) {
                        candidateSpots.push(placementPos);
                    }
                }
            }
        }
        if (candidateSpots.length === 0) return null;

        let bestPath = null;
        let minPathLength = Infinity;
        for (const spot of candidateSpots) {
            // --- 传递新地图 ---
            const path = this.findPathAStar(bot, botPos, spot, staticGrid, dangerMap, escapeRouteMap);
            if (path && path.length < minPathLength) {
                minPathLength = path.length;
                bestPath = path;
            }
        }

        if (!bestPath) return null;

        if (bestPath.length <= 1) {
            const tempGridForEscape = staticGrid.map(r => [...r]);
            tempGridForEscape[botPos.y][botPos.x] = 1;

            const simulatedBomb = {
                x: botPos.x * this.GRID_SIZE, y: botPos.y * this.GRID_SIZE,
                radius: bot.explosionRadius, timer: 3000,
                creationTime: serverTime
            };
            const futureGameState = {
                bombs: [...gameState.bombs, simulatedBomb],
                explosions: [...gameState.explosions]
            };
            const futureDangerMap = this.buildDangerMap(futureGameState, staticGrid, serverTime);

            const escapePath = this.findPathToSafety(bot, botPos, tempGridForEscape, futureDangerMap);
            if (escapePath) return { type: 'bomb', safePath: escapePath.slice(1) };

        } else {
            return { type: 'move', path: bestPath.slice(1) };
        }
        return null;
    }

    findBestPowerup(bot, gameState, staticGrid, dangerMap, escapeRouteMap) {
        const botPos = this.getGridPos(bot);
        let bestPath = null; let bestScore = -Infinity;
        for (const powerup of gameState.powerups) {
            const powerupPos = this.getGridPos(powerup);
            let score = 100;
            // --- 传递新地图 ---
            const path = this.findPathAStar(bot, botPos, powerupPos, staticGrid, dangerMap, escapeRouteMap);
            if (path) {
                const finalScore = score - path.length;
                if (finalScore > bestScore) { bestScore = finalScore; bestPath = path; }
            }
        }
        if(bestPath) return bestPath.slice(1);
        return null;
    }
}

if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {
    module.exports = BotAI;
}