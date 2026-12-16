# 机械臂插件

把机械臂当成一等设备接进 DSH：Agent 通过 `arm_*` 工具直接走设备 HTTP，不再经过 MCP；人通过对话输入框左侧「摄像头」按钮打开浮动摄像头窗口。

## 能力

- **能力探测**：`arm_capabilities` 实时拿固件版本、标定矩形、限位、事件板和命令清单。
- **状态与诊断**：`arm_status` 可等待回 `IDLE`；`arm_diagnose` 一次体检（状态、限位、SPIFFS、标定、日志错误行）；`arm_logs` 读设备日志环。
- **动作**：`arm_command` 只放行白名单命令；`home` 与超出标定内缩区间的大行程 `move` 必须带 `confirm`；`stop` 随时可用。
- **视觉闭环**：`arm_capture` 抓图落盘并返回路径与尺寸（JPEG 头解析，无图像依赖），用 `read_image` 直接看。透视变换默认在**本机**做（取设备原始帧 `/capture` + 四点标定，纯 JS 单应变换），比设备自带 `/transform` 快约 3 倍；没有标定角点时自动退回设备透视。配置 `transform.mode: local|device`、`transform.quality`。
- **语音**：`arm_speak` 只播报不动机械臂；`arm_talk` 走固件 `/api/talk` 做“长按说话”一站式流程（播报+移动到坐标+压推杆+松手），需设备 IDLE、text≤70 字。慧眼识字只在设备网页浮动窗内可用，设备不对外提供 OCR 接口（2026-12-11 起）。
- **事件编辑（分镜）**：`arm_board_list` / `arm_board_get` / `arm_board_edit` / `arm_board_save` / `arm_board_view`。编辑落在本地草稿，保存时校验结构、检查 96KB 上限、备份设备旧 JSON、写入后回读比对。
- **设备扫描**：`arm_scan` 扫本机私网 /24 的 :8888，发现的设备可直接用 IP 作为 `device` 参数，面板也能选。
- **视觉工具**：`arm_ocr` 拍照/本地图 → **仅本地 OCR**（有 GPU 用 RapidOCR+DirectML/CUDA，否则 CPU；Linux 优先 C++ `huiyan-ocr`，缺失时自动建 Python venv 安装 RapidOCR；云端 OCR 已彻底移除，默认不下载阿里运行时）；`arm_find_image` 模板匹配（云端 OpenCV）；面板内置按钮和模板上传。拍照/OCR/找图默认先 `move,0,0` 把机械臂挪开（preMove=true），也可显式关闭。
- **串口配置 WiFi（依赖 serialport，缺失时插件仍可启动，仅串口不可用）**：浮窗顶部「串口」按钮 → 按钮下方展开一行内联控件：串口下拉 + WiFi 名称 + 密码 + 「确定」→ 点确定后控件立即收起，Host 执行固件 `config <ssid> <password>` 写入 NVS，设备重启连新 WiFi，约 8 秒后自动 LAN 扫描新 IP；再点「串口」或「✕」可收起。走 USB CDC，不需要先知道 IP；面板会显示串口连接状态（未连接/已识别/串口错误），记住上次串口和 SSID，写入成功后自动收起并在约 8 秒后自动扫描新 IP。
- **串口驱动补全**：面板打开时自动检测 CH340/CH9102/CP210x/FTDI 芯片（sysfs 枚举，认芯片型号与是否绑定 tty）；检测到芯片但没驱动时显示「加载驱动」，Linux 依次尝试 `sudo -n modprobe ch341|cp210x|ftdi_sio` 和直接 modprobe，成功后自动刷新串口；Windows/macOS 给出装厂商驱动的提示。
- **自动镜像给 Agent**：浮窗打开且已有画面时，每次画面/标注/识字/旋转变化后约 0.7s 把当前 canvas（含红框、识字框、旋转、画面描边）POST 到 Host，覆盖保存为 `stateDir/stage/<设备>.jpg` + `.json`；工具 `arm_current_view` 返回路径与元数据，Agent 用 `read_image` 即可随时看用户窗口里现在是什么，不需要用户点按钮。
- **画面转交（可选 API）**：浮窗已自动镜像当前画布，`arm_current_view` 随时可看，因此界面上的「发给对话」按钮已移除。后端 `POST /robot-arm/frame/send` 与 `arm_view_frame` 保留：脚本显式发送时仍会写入 `stateDir/frames/<时间>.jpg`，并在下一次模型步骤的系统提示里出现路径、由 `arm_view_frame` 清除标记。
- **草稿（浮动窗右侧胶片条）**：点「＋草稿」把当前画面+标注直接存成一张卡片（不再弹备注输入，意图写在框选说明里）（本地 `stateDir/drafts/<设备>/<草稿>/`，jpg 原图 + draft.json，不受 96KB 限制）；缩略图竖排在窗口右侧（横屏时自动转到底部横排），点开查看/继续标注（标注可选中：白虚线+角点，拖动框内移动、拖动角点缩放，双击写意图文字，Delete 删除；已打开的卡片改动自动保存），右上角 × 删除，红点表示该卡片有标注，按住缩略图拖动可调整顺序（松手即保存）。支持多草稿：下拉切换、＋新建、⋯ 管理（改名/复制/删除）。双击缩略图可写一行「卡片说明」；框左上角自动显示编号，便于对话里说「第 2 个框」。**草稿只作为对话上下文**，供 Agent 通过 `arm_draft_view` 了解步骤细节，不发布到机械臂、不占设备存储。
- **聊天里的四代机械臂按钮**：输入框「元素」旁边新增「四代机械臂」按钮，点一下立即弹出浮动窗口（卡片式分区：标题栏 / 相机卡片 / 草稿胶片卡片 / 工具分组卡片 / 状态卡片；可拖动/缩放，位置和大小记在 localStorage）；打开时**不拍照**，画面留空提示“点「拍照」获取画面”，只有点拍照或识字才真正让设备拍一张。窗口按设备网页浮动页复刻：拍照、识字、框选（红色标注）、横屏/竖屏、远程控制（勾选后单击=真机点击、拖动=真机滑屏，可连续操作；动作之间不拍图，停手约 2.5s 后自动回位刷新一次）、＋草稿（主按钮）；识字结果以红框叠加在画面上，点红框内任意位置会把该框变白并在底部显示识别文本（点空白恢复计数）；识字用当前画面（有画面时不重拍）。打开时不自动选设备（显示「请先扫描设备」），扫描后选第一台（key 不匹配会提示输入一次，之后自动记住）；未选设备时点拍照/识字会提示「没有选择机械臂」。缩放/平移和“框选→事件板”仍在侧栏画面工作台。
- **画面工作台**：画布支持滚轮缩放、拖动平移、右下角 ⤡ 拖动拉伸大小、底部 −/+/适应 按钮；鼠标悬停实时显示百分比坐标；支持横/竖屏切换、区域框选后只识别选区、勾选“同步”后点击画面直接按比例下发 `move_click`。设备状态字段精简为在线/离线。
- **状态面板**：左侧栏「机械臂」，显示在线、状态机、串口、WiFi、固件、标定、最近画面、事件板列表，带扫描设备/抓图/回零/急停/拍照 OCR/找图按钮。
- **区域描述 → 事件板**：框选后双击区域 Box 可编辑描述；选择/新建事件板后点“载入事件”，会追加一个步骤（remark=描述 + rect 标注）并保存到设备。`arm_board_view` 可在对话里读回完整内容。

## 事件编辑的边界

设备上的事件板 JSON 只存结构、文字和标注；**每一步的截图存在浏览器 localStorage**（键 `lgbimg_<板名>_<步骤id>`），不随 JSON 上设备。

因此 Agent 可以完整编辑事件、步骤、备注和 0~1 比例标注，但新增步骤在设备网页编辑器里会显示“无图”，需要人在网页上补拍。工具结果会提示这一点。

## 安全

- 每台设备一个串行锁，动作不会并发叠发；设备本身是单线程 WebServer。
- 拒绝 `speed`（仅 USB 台架）、`boot`、`flash`、`ota`。
- 保存前自动备份到 `--stateDir/backups/<设备>/`；草稿在 `--stateDir/drafts/<设备>/`；抓图在 `--stateDir/captures/<设备>/`。
- 面板路由要求已登录的浏览器会话；没有 connection 服务时返回 503，不裸奔。

## 配置

```yaml
devices:
  - id: dev1
    name: 机械臂 192.168.1.100
    baseUrl: http://192.168.1.100:8888
    apiKey: <设备 api_key>
defaultDevice: dev1
stateDir: ~/.dsh/robot-arm
```

`apiKey` 也可写成 `apiKeyEnv` 指向环境变量。多设备时 `device` 参数选择目标，默认用 `defaultDevice`。

## 已知限制

- 开环步进，没有位置回读：状态只有状态机、限位和标定。
- 设备单线程：一次一条动作，等 `IDLE` 再发下一条。
- `speed` 不经过 ESP32，调速度要走 USB 台架固件。
- 设备固件内嵌 MCP 已停用（`/mcp` 仍存在但不再由本插件使用）。

## 自测

离线 mock 覆盖 11 个工具的全部主路径（动作门禁、抓图落盘、草稿/发布/漂移/备份、96KB 与标注校验），不碰真机：

```bash
node test/mock-device.test.mjs
```

## TTS 播报（arm_speak）

- 设备端 TTS 通过固件的 `/api/audio` → `tts_url`。注意固件有一个硬编码规则：`tts_url` 含 `aijxb.xyz` 或 `:9999/tts` 时，统一改走需要 `huiyan_key` 的 `/huiyan/tts` 网关；如果设备没有 `huiyan_key` 会 401，固件报 `tts_service_failed`。
- 插件默认走**本机自建 TTS**：`tts.url` 默认 `http://<本机局域网IP>:8080/tts`。插件自带跨平台本地 TTS 服务（Node HTTP，WAV 直出）：Piper 按平台自动下载，Windows/macOS 无 Piper 时用系统语音（SAPI/say），Linux 用 espeak-ng 兜底。进程首次 `arm_speak`/`arm_talk` 前会先把设备 `tts_url` 写成本地地址（返回 `ttsLocalEnsured`）；若写入或播报失败（`tts_service_failed` / 401 / 502）会改写 `tts.url` 并重试最多 3 次，返回 `ttsEndpointRepaired`。
- 新机器若出现 `POST /api/audio 失败：HTTP 502 {"error":"tts_service_failed"}`，直接再调用一次 `arm_speak` 即可自愈；若需指向自己的 TTS 服务，改插件配置 `tts.url`（服务必须返回 `{"url":"...wav|mp3"}`）。
- `arm_talk`（`/api/talk`）同样内置 TTS 自愈：只在 `step=tts`（尚未移动/压杆）失败时改 `tts_url` 并重试，避免重复按压；TTS 失败响应 `released=false`。

## 反馈与自动升级（1.6.12）

- 插件调用工具时记录结构化事件（名称、成功/失败、耗时、错误摘要）；TTS 自动修复、OCR 引擎、事件板保存摘要（步骤数/字节数/项目名 hash）也会记录；不含图片、OCR 文本、TTS 文本和工具参数。
- 生产版默认关闭自动反馈，配置 `feedback.enabled: true` 开启；开发构建默认开启并增加诊断字段。客户版通过 `make-dist` 强制生产模式，不能启用开发模式。
- 手动反馈：`arm_feedback` 工具，`note` ≤1000 字。
- 自动升级仅生产版启用：每 1 小时心跳 `https://aijxb.xyz/huiyan/device/plugin/heartbeat`；有更新则自动下载并用 sha256 校验，安装到插件目录，浮窗标题提示“已下载 vX（重启生效）”，不自动重启 DSH。开发构建不自动更新。
