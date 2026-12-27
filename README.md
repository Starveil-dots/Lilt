# 绘动 Lilt

一款面向 **2D 动画与游戏美术** 的 Windows 桌面工具。你可以手绘、导入分层素材，或让 AI 直接在画布上画图、打关键帧。画稿、动作和批注都能留在可编辑的工程里。

**[下载 Windows x64 纯净版](https://github.com/Starveil-dots/Lilt/releases/latest)** · [AI 接入](docs/先读我.md) · [操作说明](docs/操作说明.md) · [制作指令](docs/制作指令.md)

![绘动主界面：左侧图层与 AI 协作、中间透明画布、右侧关键帧属性和底部时间轴](docs/workspace.png)

## 打开第一张画布

从 [Releases](https://github.com/Starveil-dots/Lilt/releases) 的 **Assets** 下载 `Lilt-1.12.0-Windows-x64.zip`，完整解压后双击 **绘动.exe**。日常绘画无需安装开发工具。纯净版不附带工程或示例素材，第一次打开是透明画布。

1. **Ctrl + N** 新建工程；已有原画可用 **Ctrl + I** 导入。像素画在新建时选「像素」。
2. 选择图层，在不同帧改变位置、旋转或控制点，把起始关键帧的缓动改为「线性」或「平滑」，按**空格**预览。
3. **Ctrl + S** 保存可编辑的 `.lilt` 工程。**Ctrl + E** 导出静帧、序列、视频或游戏图集。MP4 和 MOV 需要在启动前将 `ffmpeg.exe` 所在目录加入 PATH。

| 要做的事 | 在哪里操作 |
| --- | --- |
| 排镜头、调节奏、做摄影机运动、绑骨骼或对口型 | **F2 制作台** |
| 编写程序画笔、表演换件、设置接点与飘带、平涂检查 | **F3 演出** |
| 圈出要返修的地方，标注单帧或一段动作 | 暂停后按 **N**，起止帧都包含在内 |
| 给游戏交付多动作角色 | 导出精灵图集与 Godot 资源，或用 `AI/lilt-player.js` 加载自己的工程 |
| 找快捷键或查看操作提示 | **F1 帮助** |

## 1.12.0 · 审片与返修

- **批注 → 两版对比**：同速播放、拖框同裁，叠加支撑线和关节轨迹。点画面追到分件与笔画，按住临时隐藏。也能遮画盲听、独听对白。
- **F2 → 分窗**：把不同动作或镜头并排放进正片。每个窗口都有独立的机位和时间键，支持双面翻页。**混音与口型**可提取逐帧开度，切换录音时保留手工闭口。
- **Ctrl + E → 预估重渲**：按镜头查看重绘范围和原因。导出有声视频可以同时保留编码前的 WAV。
- **AI 协作**：批量取帧、等待繁忙的渲染器、检查接触和遮挡、限制本次返修区间。详见[制作指令](docs/制作指令.md)。

旧工程可以直接打开。使用新功能前建议另存副本；交付网页时也请更新 `lilt-player.js`。

## 让 AI 在绘动里工作

把解压目录的 **`AI/先读我.md`** 交给能操作本机的助手。支持 MCP 的客户端可从「AI 协作 → AI 连接设置」复制配置。命令行和 MCP 需要 Node.js 22.12 或更新版本。桌面版也可连接已配置的 Codex CLI 或兼容模型服务，不附模型或密钥。

在解压后的 `AI` 目录中，可以直接查看状态或后台启动：

```powershell
node .\lilt.cjs start
node .\lilt.cjs status
```

已有窗口时会复用当前会话。用 `notes --status open` 直接读取未存盘的批注，用 `watch` 显示作画过程。多个 AI 可按图层分工，使用文档 ID 和版本号防止覆盖其他人的编辑。

**本机连接默认开启。** 同一 Windows 用户下的程序可读取和修改当前画布。在「AI 连接设置」中可以断开连接。纯净版的草稿和设置保存在 `%APPDATA%\LiltStudio-Clean`，与常规版分开。

## 从源码构建

Windows x64，构建与测试使用 Node.js 24.20。克隆仓库后在根目录运行：

```powershell
npm ci
npm test
npm start
```

- `npm run build`：生成程序画笔与播放器，进行类型检查，打包界面、CLI 和 MCP。
- `npm run pack`：生成 Windows 便携目录，位置写入 `releases/last.txt`。分发时压缩整个目录，不要只复制 exe。
- 要测试打包后的桌面导出和断点续渲，请先确保 PATH 中有 `ffmpeg` 和 `ffprobe`，再运行：

```powershell
$env:LILT_EXE = Join-Path (Get-Content .\releases\last.txt -Raw -Encoding UTF8).Trim() '绘动.exe'
node tests/cleanup-delivery.mjs
node tests/cleanup-delivery.mjs --desktop
node tests/render-routes.mjs
node tests/review-tools.mjs
node tests/panels.mjs
node tests/motion-inputs.mjs
node tests/preencode.mjs
```

桌面交互回归可分别运行 `node tests/studio-review.mjs`、`node tests/studio-panels.mjs` 和 `node tests/studio-voice.mjs`。字形检查使用 Windows 的 Arial 和微软雅黑。

测试使用隔离档案。渲染默认自动清理中间文件，保留少量返修缓存；长镜头被中断后，使用同一档案、相同参数重发命令即可继续。详见[缓存与续渲](docs/制作指令.md#渲染后留多少缓存)。
