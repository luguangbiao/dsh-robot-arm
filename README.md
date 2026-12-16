# 机械臂 DSH 插件（客户版）

把 ESP32-S3 机械臂接入 DeepSeek Harness：Agent 工具 + 浮动摄像头窗口 + 草稿标注 + 串口配网。

## 安装

```text
plugin_manager install_bundle target: https://aijxb.xyz/huiyan/device/plugin/file/robot-arm.tgz
```

编辑 `cordis.patch.yml`，把 `baseUrl` 改成机械臂的局域网地址（默认 `http://192.168.1.100:8888`）。
设备 `apiKey` 默认 `admin`，一般不用改。

## OCR

默认优先本地 OCR：首次使用会从插件配置的运行时地址下载对应平台包并缓存，失败自动回退云端。
离线环境可在 `ocr` 配置里指定已安装的二进制与模型目录。

## 文档

- 功能说明：`docs/DETAIL.md`
- Agent 技能：`assets/robot-arm.md`
