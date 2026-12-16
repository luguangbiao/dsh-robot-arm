# 机械臂操作技能（robot-arm 插件）

机械臂 = ESP32-S3（Web/相机/透视，`http://<ip>:8888`）+ D5 下位机（X/Y 步进 + 磁力推杆）。
本插件直接走设备 HTTP，**不要再调用 `mcp__lgb*` 工具**（已停用）。

## 第一步：先探能力

```text
arm_capabilities            → 固件/在线/标定/限位/事件板/可用命令
```

能力必须以实时返回为准：换设备、换固件后命令集和标定都可能变。

## 工具地图

| 目的 | 工具 |
|---|---|
| 能力清单 | `arm_capabilities` |
| 状态（可等空闲） | `arm_status` |
| 动作命令 | `arm_command` |
| 抓图落盘 | `arm_capture` |
| 局域网扫描 | `arm_scan`（发现的 IP 可直接当 device） |
| 拍照+OCR（仅本地：有 GPU 用 GPU，否则 CPU） | `arm_ocr` |
| 找图/模板匹配 | `arm_find_image` |
| 看用户浮窗当前画面 | `arm_current_view` |
| 日志 | `arm_logs` |
| 一键体检 | `arm_diagnose` |
| 语音播报 | `arm_speak`（不动臂，401/502 时自动把设备 tts_url 修到免 key 端点并重试） |
| 长按说话 | `arm_talk`（`/api/talk`：TTS→移动到 (x,y)→压推杆→外放→收回；需 IDLE，text≤70 字） |
| 反馈 | `arm_feedback`（查看反馈/升级状态，或提交用户备注；结构化事件，不上传图片/OCR文本/TTS文本） |
| 事件板 | `arm_board_list` / `arm_board_get` / `arm_board_edit` / `arm_board_save` / `arm_board_view` |

## 视觉与找图

```text
arm_scan                        扫本机私网 /24 的 :8888，返回设备 id=IP
arm_capture                     抓图落盘
arm_ocr                         抓图（或本地图）→ 本地 OCR（有 GPU 用 RapidOCR DirectML/CUDA，否则 CPU CLI），返回文字/坐标
arm_find_image                  抓图 + 本地模板 → 云端 OpenCV 模板匹配
                                → found/confidence/x/y（归一化中心）
```

- OCR **只走本机**：有 GPU（onnxruntime DirectML/CUDA）用本地 GPU 引擎，否则用本机 CPU RapidOCR；云端 OCR 已移除，图片不会上送。跨平台：Linux 优先本机 C++ `huiyan-ocr`；缺失或需要 GPU 时自动创建 Python venv 并 pip 安装 RapidOCR（Windows 装 onnxruntime-directml，Linux 有 NVIDIA 装 onnxruntime-gpu 失败退回 CPU，macOS 装 onnxruntime CPU；`ocr.autoProvision` 默认开，可用 `ocr.python` 指定已有 Python）。默认不从阿里服务器下载 OCR 运行时。
- 模板找图仍走云端 OpenCV 接口 `aijxb.xyz/huiyan/match`（与 OCR 无关）。
- OCR 结果坐标是 0~1 归一化；找图 x/y 是模板中心在画面中的比例。
- 面板上也能直接扫描设备、拍照 OCR、上传模板找图、点事件板查看内容。

## 看用户浮窗

用户说「看图 / 看下屏幕 / 这个画面」时，直接调 `arm_current_view`，再 `read_image` 返回的路径——不需要用户点任何按钮。

- 浮窗会把当前 canvas（含红框标注、识字框、旋转、画面描边）自动镜像到 `stateDir/stage/<设备>.jpg`；
- 返回 `ok:false` 说明浮窗还没打开或还没出画面：让用户打开「四代机械臂」拍一张，或改用 `arm_capture` 自己抓；
- 界面上的「发给对话」按钮已移除（画面会自动镜像）。若脚本调用 `POST /robot-arm/frame/send` 显式发送，系统提示会出现路径，用 `arm_view_frame` 取元数据并清除标记。

## 标注与意图

浮窗画布上的红框是活动的：点一下选中（白虚线+四角），拖动移动，双击弹出输入框写“这段框选是什么意思”，Delete 删除选中框。

- 意图文字会画在框上方并随草稿保存（annotation.label），用 `arm_draft_view` 可读到；草稿只供对话理解，不发布到机械臂。
- 读草稿先调 `arm_draft_brief`（目的/卡片说明/框编号/中心/下一张提示），再按需 `read_image`；图与图不一定连续，按说明推断，别假设都是操作步骤；
- `arm_current_view` 返回的 meta 里带 `labels`；`arm_draft_view` 的 `marks` 还带每段框选的 `x1/y1/x2/y2` 与中心 `cx/cy`（0~1），可直接用 `arm_command move_click,<cx>,<cy>,...` 执行；
- 按草稿执行前先抓图确认当前画面与草稿一致，不一致就先问用户；
- 远程控制模式下拖动是滑屏，不会选中标注；要编辑标注先取消「远程控制」。

## TTS（arm_speak）与设备 tts_url

- 固件规则：设备 `tts_url` 里只要含 `aijxb.xyz` 或 `:9999/tts`，`/api/audio` 会强制改走带 `huiyan_key` 的 `http://aijxb.xyz/huiyan/tts` 网关；设备已取消 `huiyan_key` 时会 401 → 固件返回 `502 tts_service_failed`。
- 默认 TTS **全部走本机自建服务**：`tts.url` 默认 `http://<本机局域网IP>:8080/tts`；插件自带跨平台本地 TTS 服务（Piper 按 OS 自动下载，Windows/macOS 无 Piper 时用系统语音 SAPI/say，Linux 用 espeak-ng 兜底；WAV 直出，不访问阿里云/微软）。
- 插件在进程内首次 `arm_speak`/`arm_talk` 时，会先通过 `/save_sys_config` 把设备 `tts_url` 指到该本地地址（每设备一次，返回 `ttsLocalEnsured`）；失败时仍保留自愈重试：`tts_service_failed / 401 / 502` 时改写 `tts.url` 并最多重试 3 次。
- 本地 TTS 失败排查：`systemctl --user status local-tts`（本机可选实现）或看插件日志「本地 TTS 已启动 :8080」；Windows/macOS 首次需放行防火墙 8080。
- 端口 8080 需系统防火墙允许入站（Windows/macOS 首次绑定会弹防火墙授权；Linux 需放行 8080）。
- 返回里 `ttsEndpointRepaired: true` 表示本次触发了自愈；之后设备已持久化为新地址，不会每次重写。
- 若要自定义 TTS 地址，在插件 config 里配 `tts.url`（必须是固件能直接访问、返回 `{"url": "..."}` 的 JSON 接口）。

## 坐标与命令

- 标定矩形 `x1,y1,x2,y2`（步进），来自 `arm_capabilities.calibration`。
- `move,x,y` 吃**绝对步进坐标**，不是百分比；`move_click` / `drag` 吃 `xp,yp` 百分比（0~1）。
- 百分比在矩形内换算；`move` 的目标应落在矩形内缩区间。
- 命令白名单：`move` `move_click` `drag` `z_click` `z_down` `z_up` `home` `lim` `ver` `cfg` `id` `stop` `fanall`。
- `speed` 只在 USB 台架放行，ESP32 不放行；`boot`/`flash`/`ota` 一律不要碰。
- `arm_capture` / `arm_ocr` / `arm_find_image` 默认先执行 `move,0,0`（preMove=true）把机械臂挪开，避免挡住镜头；确认无遮挡时可显式传 `preMove:false`。

## 红线（硬性）

1. **不确定位置先 `home`**（约 8~16s），再做绝对坐标动作。
2. `move` 超出标定矩形 10%~90% 区间、或任何 `home`，必须带 `confirm: true`；先小步试探。
3. 运动中收到 `LIMIT_STOP` / 错误，立即 `arm_command {cmd:"stop"}`，不要继续发。
4. `z_down` 有 20s 看门狗会自动收回；不要依赖它长按，需要保持就周期续，结束必须 `z_up`。
5. 设备 WebServer 单线程：一次只发一个动作，等 `arm_status` 回 `IDLE` 再发下一条。
6. 断电/复位后坐标归零（自动回零），不要假设上次位置。
7. 事件板保存前 `arm_board_save` 会自动备份旧 JSON；删板/改板名前先确认。

## 区域描述（面板）

```text
框选 → 双击区域 Box → 输入描述 → 选择/新建事件板 → 载入事件
```

面板会把描述作为步骤 remark + rect 标注追加到事件板最后一个事件（没有事件就新建“屏幕问题”），然后保存到设备；对话里用 `arm_board_view` 读取。

## 事件编辑数据模型

```json
{
  "name": "bmw3bi7yn", "title": "标题", "project": "项目", "updated": 1793883612309,
  "events": [
    { "id": "e...", "title": "事件 1", "note": "",
      "steps": [
        { "id": "s...", "scene": "s...", "width": 603, "height": 1275,
          "remark": "这一步做什么",
          "annotations": [
            {"id":"a1","type":"rect","x1":0.11,"y1":0.12,"x2":0.53,"y2":0.37,"color":"#ff1a1a","label":"目标"},
            {"id":"a2","type":"arrow","x1":0.71,"y1":0.66,"x2":0.75,"y2":0.36,"color":"#ff1a1a","label":"方向"}
          ] }
      ] }
  ]
}
```

- `name`：2~16 位 `[A-Za-z0-9_-]`；事件板整体 ≤96KB。
- 标注坐标是 **0~1 相对图片比例**，类型 `rect` / `arrow` / `point`。
- **步骤截图存在浏览器 localStorage（`lgbimg_<板名>_<步骤id>`），不随 JSON 上设备。** 所以 Agent 只能编辑结构、文字和标注；新增步骤在设备网页编辑器里会显示“无图”，需要人在网页上补拍。
- 旧板可能用 `instruction` 字段而不是 `remark`；编辑时保留原字段。

## 推荐流程

**执行一个动作**

```text
arm_status → 确认 IDLE / 串口在
arm_command {cmd:"move,800,600"} → 等 IDLE
arm_capture → 用 read_image 看结果
```

**做事件编辑**

```text
arm_board_list
arm_board_get {name:"xxx"}            # 先看结构和已有步骤
arm_board_edit {name:"xxx", ops:[
  {op:"add_event", title:"新事件"},
  {op:"add_step", event:0, step:{remark:"点击微信图标"}},
  {op:"add_annotation", event:0, step:0, annotation:{type:"rect", x1:.1,y1:.2,x2:.3,y2:.4,label:"微信"}}
]}
arm_board_save {name:"xxx"}
```

- ops 里的 `event` / `step` 是 **0 基下标**。
- `arm_board_edit` 只改本地草稿（设备不动）；`arm_board_save` 才写设备，并自动备份旧 JSON。
- 保存前会做结构校验和 96KB 检查；有 error 时先修，不要硬存。

## 故障对照

| 现象 | 处理 |
|---|---|
| 设备离线（no route to host） | 确认供电和 IP；`arm_capabilities` 会显示配置里的 URL |
| 401 | `apiKey` 与设备不一致 |
| 409 device_busy | 设备正在动作，等 `IDLE` 或 `stop` |
| 保存 400 bad json/size | 板子超 96KB，拆事件或压缩标注 |
| 步骤没图 | 浏览器 localStorage 无缓存，需在设备网页编辑器补拍 |


## 反馈与自动升级（1.6.13）

- 反馈：工具调用/错误/关键恢复事件（TTS 修复、OCR 引擎、工程事件板摘要）会进入本地队列，批量上报 `https://aijxb.xyz/huiyan/device/plugin_feedback`；不包含图片、OCR 文字、TTS 文本、工具参数、事件板名称（只传 hash）。
- 生产版反馈默认关闭（`feedback.enabled` 才开）；开发构建（只有本机源码）默认开启并额外上传诊断字段。生产包由 `make-dist` 强制 `BUILD_MODE='prod'`，不能通过配置/环境变量开启开发模式。
- 自动升级：生产版每 1 小时心跳 `https://aijxb.xyz/huiyan/device/plugin/heartbeat`，发现新版本自动下载校验 sha256、覆盖安装到插件目录，浮窗标题提示「已下载 vX（重启生效）」；**不会自动重启 DSH**。开发构建不自动更新（避免覆盖源码）。
- `arm_feedback {note:"..."}` 可提交用户备注（≤1000 字），即使自动反馈关闭也会发送该备注。


## 取图失败排查（1.6.14）

- 浮窗显示具体错误：`取图失败：<服务端错误>`。插件默认使用固件 API Key `admin`，不再弹密钥确认框；若设备改过共享 Key，在配置里给对应 device 填 `apiKey`（无需界面输入）。
- 若提示“没有可用的标定角点”会自动回退设备透视；若仍失败看具体 HTTP 错误。
