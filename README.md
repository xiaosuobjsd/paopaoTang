# paopaoTang（泡泡堂在线多人版）

基于 Node.js、Express、Socket.IO 和 HTML5 Canvas 实现的多人在线泡泡堂（Crazy Arcade）网页游戏。

## 功能特性

- **大厅与房间系统**：输入昵称进入大厅，支持创建房间、查看房间列表并加入对战。
- **实时多人联机**：服务端 30Hz 状态同步，支持多人同场竞技。
- **AI 机器人补位**：房主开始游戏时，若房间内玩家不足 4 人，自动补充 AI 机器人参与对战。
- **经典道具机制**：炸毁砖块随机掉落道具，可提升泡泡上限、爆炸威力与移动速度。

## 快速开始

### 环境要求

- [Node.js](https://nodejs.org/)（建议 v16 及以上）

### 安装与启动

```bash
# 安装依赖
npm install

# 启动服务（默认监听 3000 端口，可通过 PORT 环境变量修改）
npm start
```

启动后在浏览器打开 `http://localhost:3000` 即可开始游戏。

## 操作说明

- `↑` / `↓` / `←` / `→`：控制角色移动
- `Space`：放置泡泡

## 项目结构

```text
paopaoTang/
├── index.html          # 前端主页面
├── css/                # 样式与字体声明
├── font/               # 本地字体资源
├── js/
│   ├── server.js       # Express + Socket.IO 游戏服务端
│   ├── script.js       # Canvas 渲染与客户端联机逻辑
│   └── bot_ai.js       # 机器人寻路与规避决策
├── package.json
└── package-lock.json
```
