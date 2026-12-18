/**
 * Browser half of the `@local/dsh-robot-arm` bundle.
 *
 * It contributes two things to the Harness Web UI:
 *  - a left-sidebar panel entry (`sidebar.panellist`) with an online dot,
 *  - the matching centre page (`main`, key `robot-arm`) with live device state,
 *    the latest camera frame, quick actions, and the event-board inventory.
 *
 * All data comes from same-origin Host routes registered by index.js:
 * `/robot-arm/state`, `/robot-arm/image`, `/robot-arm/action`.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-robot-arm',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    const NS = 'robot-arm'
    const PANEL_ID = 'robot-arm'
    const STATE_ENDPOINT = '/robot-arm/state'
    const IMAGE_ENDPOINT = '/robot-arm/image'
    const ACTION_ENDPOINT = '/robot-arm/action'
    const SCAN_ENDPOINT = '/robot-arm/scan'
    const OCR_ENDPOINT = '/robot-arm/ocr'
    const MATCH_ENDPOINT = '/robot-arm/match'
    const BOARD_ENDPOINT = '/robot-arm/board'
    const BOARD_APPEND_ENDPOINT = '/robot-arm/board/append'
    const POLL_MS = 5000

    const dicts = {
      zh: {
        panel: '机械臂',
        title: '机械臂',
        subtitle: '设备状态、画面与事件板；数据每 5 秒刷新',
        back: '返回对话',
        device: '设备',
        online: '在线',
        offline: '离线',
        state: '系统状态',
        serial: '下位机',
        serialConnected: '串口已连通',
        serialLost: '串口断开',
        wifi: '信号',
        version: '固件',
        secure: '安全',
        busy: '相机/音频忙',
        idle: '空闲',
        calibration: '标定',
        actions: '快捷动作',
        refresh: '刷新',
        capture: '抓图',
        home: '回零',
        stop: '急停',
        frame: '最近画面',
        frameEmpty: '还没有画面',
        frameFail: '取图失败',
        boards: '事件板',
        boardsEmpty: '设备上没有事件板',
        steps: '步',
        updated: '更新于',
        error: '错误',
        loading: '加载中…',
        confirmHome: '回零会整机复位（8~16 秒），继续？',
        confirmCaptured: '已抓图',
        running: '执行中…',
        scan: '扫描设备',
        scanning: '扫描中…',
        scanFound: '发现设备',
        scanNone: '没有扫描到设备',
        scanFirst: '请先扫描设备',
        vision: '视觉工具',
        ocr: '拍照 + OCR',
        ocrRunning: '识别中…',
        ocrEmpty: '还没有识别结果',
        findImage: '找图（模板匹配）',
        template: '模板图片',
        threshold: '阈值',
        matchFound: '匹配到',
        matchMiss: '未匹配到',
        boardDetail: '事件板内容',
        boardSteps: '步骤',
        boardLoading: '读取事件板…',
        chooseTemplate: '选择模板图片',
        edge: '边缘',
        portrait: '竖屏',
        landscape: '横屏',
        region: '区域框选',
        sync: '远程控制',
        photo: '拍照',
        recognize: '文字识别',
      },
      en: {
        panel: 'Robot arm',
        title: 'Robot arm',
        subtitle: 'Status, camera, and event boards; refresh every 5 s',
        back: 'Back to conversation',
        device: 'Device',
        online: 'Online',
        offline: 'Offline',
        state: 'System state',
        serial: 'Controller',
        serialConnected: 'Serial link up',
        serialLost: 'Serial link down',
        wifi: 'Signal',
        version: 'Firmware',
        secure: 'Security',
        busy: 'Camera / audio busy',
        idle: 'Idle',
        calibration: 'Calibration',
        actions: 'Quick actions',
        refresh: 'Refresh',
        capture: 'Capture',
        home: 'Home',
        stop: 'Stop',
        frame: 'Latest frame',
        frameEmpty: 'No frame yet',
        frameFail: 'Capture failed',
        boards: 'Event boards',
        boardsEmpty: 'No event boards on the device',
        steps: 'steps',
        updated: 'Updated',
        error: 'Error',
        loading: 'Loading…',
        confirmHome: 'Homing resets the arm and takes 8–16 s. Continue?',
        confirmCaptured: 'Captured',
        running: 'Working…',
        scan: 'Scan devices',
        scanning: 'Scanning…',
        scanFound: 'Devices found',
        scanNone: 'No devices found',
        scanFirst: 'Scan devices first',
        vision: 'Vision tools',
        ocr: 'Capture + OCR',
        ocrRunning: 'Recognizing…',
        ocrEmpty: 'No OCR result yet',
        findImage: 'Find image (template)',
        template: 'Template image',
        threshold: 'Threshold',
        matchFound: 'Match found',
        matchMiss: 'No match',
        boardDetail: 'Event board content',
        boardSteps: 'steps',
        boardLoading: 'Loading board…',
        chooseTemplate: 'Choose template image',
        edge: 'Edge',
        portrait: 'Portrait',
        landscape: 'Landscape',
        region: 'Select region',
        sync: 'Sync',
        photo: 'Capture',
        recognize: 'Recognize text',
      },
    }

    const css = `
      .ra-page { height: 100%; overflow: auto; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); }
      .ra-inner { width: 100%; max-width: none; margin: 0; padding: 18px 24px 40px; display: flex; flex-direction: column; gap: 16px; }
      .ra-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
      .ra-title { margin: 0; font-size: 20px; font-weight: 600; }
      .ra-sub { margin: 6px 0 0; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .ra-btn { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        border-radius: 8px; padding: 6px 12px; font-size: 12px; cursor: pointer; }
      .ra-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .ra-btn:disabled { opacity: .45; cursor: default; }
      .ra-btn-danger { border-color: var(--dsw-alias-state-error-primary); color: var(--dsw-alias-state-error-primary); }
      .ra-card { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); border-radius: 12px; padding: 16px; }
      .ra-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
      .ra-dot { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
      .ra-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 12px 18px; margin-top: 14px; }
      .ra-label { font-size: 11px; color: var(--dsw-alias-label-tertiary); }
      .ra-value { font-size: 13px; margin-top: 3px; font-variant-numeric: tabular-nums; }
      .ra-badge { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
      .ra-frame { margin-top: 12px; border-radius: 10px; overflow: hidden; background: var(--dsw-alias-bg-layer-2); min-height: 180px; display: flex; align-items: center; justify-content: center; }
      .ra-frame img { display: block; max-width: 100%; max-height: 420px; object-fit: contain; }
      .ra-empty { font-size: 12px; color: var(--dsw-alias-label-tertiary); padding: 28px; }
      .ra-list { display: flex; flex-direction: column; gap: 8px; margin-top: 12px; }
      .ra-item { display: flex; align-items: center; justify-content: space-between; gap: 12px; border: 1px solid var(--dsw-alias-border-l1);
        border-radius: 8px; padding: 10px 12px; }
      .ra-item-title { font-size: 13px; }
      .ra-item-sub { font-size: 11px; color: var(--dsw-alias-label-tertiary); margin-top: 2px; }
      .ra-error { font-size: 12px; color: var(--dsw-alias-state-error-primary); white-space: pre-wrap; }
      .ra-select { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        border-radius: 8px; padding: 5px 8px; font-size: 12px; }
      .ra-pre { margin: 10px 0 0; padding: 12px; border-radius: 8px; background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); font: 12px/1.6 ui-monospace, SFMono-Regular, Menlo, monospace;
        white-space: pre-wrap; max-height: 360px; overflow: auto; }
      .ra-thumb { max-width: 180px; max-height: 140px; border-radius: 6px; border: 1px solid var(--dsw-alias-border-l1); object-fit: contain; }
      .ra-tag { font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .ra-input { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary);
        border-radius: 8px; padding: 5px 8px; font-size: 12px; width: 84px; }
      .ra-board { cursor: pointer; }
      .ra-board:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .ra-stage { position: relative; margin-top: 12px; min-height: 300px; height: clamp(320px, 58vh, 680px); overflow: hidden;
        border-radius: 10px; background: var(--dsw-alias-bg-layer-2); display: flex; align-items: center; justify-content: center;
        touch-action: none; user-select: none; }
      .ra-canvas-wrap { position: relative; display: inline-block; transform-origin: center center; }
      .ra-canvas { display: block; max-width: 100%; max-height: 100%; width: auto; height: auto; }
      .ra-sel { position: absolute; border: 2px solid var(--dsw-alias-state-warning-primary); background: rgba(210, 153, 34, .14);
        box-shadow: 0 0 0 9999px rgba(0, 0, 0, .28); pointer-events: none; }
      .ra-pos { position: absolute; left: 10px; top: 10px; padding: 3px 8px; border-radius: 6px; background: rgba(0, 0, 0, .62);
        color: #fff; font: 12px/1.4 ui-monospace, Menlo, monospace; pointer-events: none; z-index: 3; }
      .ra-overlay { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
        color: var(--dsw-alias-label-tertiary); font-size: 12px; background: var(--dsw-alias-bg-layer-2); z-index: 4; }
      .ra-zoombar { position: absolute; left: 10px; bottom: 10px; display: flex; align-items: center; gap: 5px; z-index: 5; }
      .ra-zoom-btn { min-width: 26px; height: 26px; padding: 0 7px; border-radius: 6px; border: 1px solid rgba(255,255,255,.25);
        background: rgba(0,0,0,.62); color: #fff; font-size: 13px; cursor: pointer; line-height: 1; }
      .ra-zoom-btn:hover { background: rgba(0,0,0,.82); }
      .ra-zoom-label { min-width: 46px; text-align: center; padding: 3px 6px; border-radius: 6px; background: rgba(0,0,0,.55);
        color: #fff; font: 12px/1.4 ui-monospace, Menlo, monospace; }
      .ra-resize-handle { position: absolute; right: 0; bottom: 0; width: 26px; height: 26px; z-index: 6;
        cursor: nwse-resize; display: flex; align-items: flex-end; justify-content: flex-end; padding: 3px;
        color: rgba(255,255,255,.75); font-size: 15px; background: linear-gradient(135deg, transparent 48%, rgba(0,0,0,.45) 50%); }
      .ra-toolbar { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 12px; }
      .ra-btn-active { border-color: var(--dsw-alias-state-warning-primary); color: var(--dsw-alias-state-warning-primary); }
      .ra-sync { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--dsw-alias-label-secondary); cursor: pointer; }
      .ra-sync input { accent-color: var(--dsw-alias-state-success-primary); }
      .ra-sel-label { position: absolute; left: 0; bottom: 100%; margin-bottom: 4px; max-width: 260px; padding: 3px 7px;
        border-radius: 5px; background: rgba(0,0,0,.72); color: #fff; font-size: 11px; white-space: normal; pointer-events: none; }
      .ra-region-editor { margin-top: 12px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 10px;
        display: flex; flex-direction: column; gap: 8px; background: var(--dsw-alias-bg-layer-2); }
      .ra-textarea { width: 100%; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 8px; font: 12px/1.5 inherit; resize: vertical; }
      .ra-input-wide { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary); border-radius: 8px; padding: 5px 8px; font-size: 12px; width: 180px; }
      @media (min-width: 1180px) {
        .ra-inner { display: grid; grid-template-columns: minmax(0, 1.7fr) minmax(360px, 1fr); align-items: start; }
        .ra-head { grid-column: 1 / -1; }
        .ra-inner > .ra-card:nth-of-type(1) { grid-column: 1; grid-row: 2 / span 2; }
        .ra-inner > .ra-card:nth-of-type(2) { grid-column: 2; grid-row: 2; }
        .ra-inner > .ra-card:nth-of-type(3) { grid-column: 2; grid-row: 3; }
      }
    `


    function useArmState(deviceId, refreshKey) {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState(null)
      React.useEffect(() => {
        let disposed = false
        let timer = null
        const load = async () => {
          try {
            const query = deviceId ? `?device=${encodeURIComponent(deviceId)}` : ''
            const response = await fetch(STATE_ENDPOINT + query, { credentials: 'same-origin' })
            if (!response.ok) throw new Error(`HTTP ${response.status}`)
            const body = await response.json()
            if (disposed) return
            setState(body)
            setError(null)
          } catch (caught) {
            if (disposed) return
            setError(String(caught && caught.message ? caught.message : caught))
          } finally {
            if (!disposed) timer = setTimeout(load, POLL_MS)
          }
        }
        load()
        return () => {
          disposed = true
          if (timer !== null) clearTimeout(timer)
        }
      }, [deviceId, refreshKey])
      return { state, error }
    }

    function statusDot(online) {
      return h('span', {
        className: 'ra-dot',
        style: { background: online ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-error-primary)' },
      })
    }

    function Field({ label, value }) {
      return h('div', null, h('div', { className: 'ra-label' }, label), h('div', { className: 'ra-value' }, value))
    }

    // ── floating camera window (device-page replica) ────────────
    const floatStore = {
      open: (() => { try { return sessionStorage.getItem('robot-arm-float-open') === '1' } catch { return false } })(),
      device: '', opening: false, preloaded: null,
    }
    let lastFrame = null
    const floatListeners = new Set()
    function setFloat(patch) {
      Object.assign(floatStore, patch)
      if (Object.prototype.hasOwnProperty.call(patch, 'open')) {
        try { sessionStorage.setItem('robot-arm-float-open', patch.open ? '1' : '0') } catch {}
      }
      for (const listener of [...floatListeners]) listener()
    }
    function useFloatStore() {
      const [, force] = React.useReducer(value => value + 1, 0)
      React.useEffect(() => {
        const listener = () => force()
        floatListeners.add(listener)
        return () => floatListeners.delete(listener)
      }, [])
      return floatStore
    }

    const floatCss = `
      .raf-window { position: fixed; z-index: 60; display: flex; flex-direction: column; min-width: 360px; min-height: 320px;
        font-size: 12px;
        background: linear-gradient(180deg, var(--dsw-alias-bg-layer-1), var(--dsw-alias-bg-base));
        color: var(--dsw-alias-label-primary); border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 16px; box-shadow: 0 28px 80px rgba(0,0,0,.55), 0 2px 0 rgba(255,255,255,.04) inset; overflow: hidden; }
      .raf-bar { position: relative; height: 42px; flex-shrink: 0; display: flex; align-items: center; gap: 8px; padding: 0 84px 0 14px;
        background: linear-gradient(180deg, var(--dsw-alias-bg-layer-2), var(--dsw-alias-bg-layer-1));
        border-bottom: 1px solid var(--dsw-alias-border-l1); cursor: move; user-select: none; touch-action: none; }
      .raf-title { font-size: 12px; font-weight: 600; white-space: nowrap; }
      .raf-dev { flex: 1; font-size: 12px; color: var(--dsw-alias-label-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .raf-dev-select { max-width: 220px; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary); border-radius: 6px; padding: 2px 6px; font-size: 12px; }
      .raf-scan { border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border-radius: 6px; padding: 3px 8px; font-size: 12px; cursor: pointer; }
      .raf-close { position: absolute; top: 0; right: 0; width: 36px; height: 36px; z-index: 8; border: 0;
        background: transparent; color: var(--dsw-alias-label-secondary); font-size: 15px; cursor: pointer; padding: 0;
        display: flex; align-items: center; justify-content: center; border-top-right-radius: 9px; }
      .raf-close:hover { color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-interactive-bg-hover); }
      .raf-update-btn { position: absolute; top: 0; right: 36px; width: 42px; height: 36px; z-index: 8; border: 0;
        background: transparent; color: var(--dsw-alias-label-secondary); font-size: 11px; cursor: pointer; padding: 0;
        display: flex; align-items: center; justify-content: center; border-top-right-radius: 9px; }
      .raf-update-btn:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
      .raf-update-btn:disabled { opacity: .6; cursor: wait; }
      .raf-pos { position: absolute; left: 8px; top: 8px; z-index: 4; padding: 2px 7px; border-radius: 5px;
        background: rgba(0,0,0,.6); color: #fff; font: 12px/1.4 ui-monospace, Menlo, monospace; pointer-events: none; }
      .raf-dot { position: absolute; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 50%;
        background: #00e5ff; box-shadow: 0 0 0 3px rgba(0,229,255,.25); pointer-events: none; z-index: 5; }
      .raf-ripple { position: absolute; width: 14px; height: 14px; margin: -7px 0 0 -7px; border-radius: 50%;
        border: 2px solid #00e5ff; pointer-events: none; z-index: 5; animation: raf-ripple .6s ease-out forwards; }
      @keyframes raf-ripple { from { transform: scale(.5); opacity: .95; } to { transform: scale(3.4); opacity: 0; } }
      .raf-stage { position: relative; flex: 1; min-height: 0; overflow: hidden; display: flex; align-items: center;
        justify-content: center; background: radial-gradient(120% 90% at 50% 0%, #0d141c 0%, #05080c 70%); }
      .raf-stage canvas { display: block; touch-action: none; cursor: crosshair; }
      .raf-overlay { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; z-index: 3;
        font-size: 12px; color: #8b949e; background: rgba(7,11,16,.85); padding: 14px; text-align: center; white-space: pre-wrap; word-break: break-word; }
      .raf-modal { position: absolute; inset: 0; z-index: 45; display: flex; align-items: center; justify-content: center; background: rgba(0,0,0,.55); padding: 16px; }
      .raf-modal-box { width: min(420px, 100%); background: var(--dsw-alias-bg-base); border: 1px solid var(--dsw-alias-border-l2);
        border-radius: 12px; padding: 14px; box-shadow: 0 12px 32px rgba(0,0,0,.35); display: flex; flex-direction: column; gap: 10px; }
      .raf-modal-title { font-size: 13px; font-weight: 600; }
      .raf-modal-text { font-size: 12px; color: var(--dsw-alias-label-tertiary); white-space: pre-wrap; word-break: break-word; }
      .raf-modal-input { width: 100%; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px; padding: 7px 9px;
        font-size: 12px; background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
      .raf-modal-error { font-size: 12px; color: var(--dsw-alias-state-error-primary); white-space: pre-wrap; word-break: break-word; }
      .raf-modal-actions { display: flex; justify-content: flex-end; gap: 8px; }
      .raf-tools { flex-shrink: 0; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 0 10px; padding: 6px; user-select: none;
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; background: var(--dsw-alias-bg-base); }
      .raf-tool-group { display: flex; align-items: center; gap: 2px; padding: 2px; border-radius: 8px;
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l1); }
      .raf-tool-group + .raf-tool-group { margin-left: 2px; }
      .raf-tool-group.raf-tool-group-draft { margin-left: auto; }
      .raf-btn-wide { min-width: 80px; justify-content: center; }
      .raf-btn-draft { min-width: 104px; font-weight: 600; letter-spacing: .02em;
        box-shadow: 0 2px 8px rgba(0,0,0,.18); }
      .raf-tool-group-draft { margin-left: auto; background: transparent; border: 0; border-left: 1px solid var(--dsw-alias-border-l2);
        border-radius: 0; padding: 2px 0 2px 12px; }
      .raf-btn { border: 1px solid transparent; background: transparent;
        color: var(--dsw-alias-label-primary); border-radius: 7px; padding: 4px 9px; font-size: 12px; cursor: pointer; }
      .raf-btn:hover { background: var(--dsw-alias-interactive-bg-hover); border-color: var(--dsw-alias-border-l2); }
      .raf-btn:disabled { opacity: .5; cursor: default; }
      .raf-btn.on { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #fff; }
      .raf-btn-primary { background: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); color: #fff; }
      .raf-btn-primary:hover { background: var(--dsw-alias-brand-primary); filter: brightness(1.08); }
      .raf-btn:disabled .raf-spinner { opacity: .9; }
      .raf-spinner { display: inline-block; width: 10px; height: 10px; margin-right: 5px; vertical-align: -1px;
        border: 2px solid currentColor; border-top-color: transparent; border-radius: 50%; animation: raf-spin .8s linear infinite; }
      @keyframes raf-spin { to { transform: rotate(360deg); } }
      .raf-sync { display: inline-flex; align-items: center; gap: 4px; padding: 3px 6px; border-radius: 6px; font-size: 12px;
        color: var(--dsw-alias-label-secondary); cursor: pointer; }
      .raf-sync:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .raf-ocr { flex-shrink: 0; min-height: 26px; max-height: 64px; overflow: auto; margin: 10px; padding: 6px 10px;
        font-size: 12px; color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; white-space: pre-wrap; }
      .raf-ocr.error { color: var(--dsw-alias-state-error-primary); }
      .raf-empty { font-size: 12px; color: #8b949e; padding: 20px; text-align: center; line-height: 1.8; }
      .raf-refresh { position: absolute; right: 8px; top: 8px; z-index: 4; padding: 2px 7px; border-radius: 5px;
        background: rgba(0,0,0,.6); color: #fff; font: 12px/1.4 ui-monospace, Menlo, monospace; pointer-events: none; }
      .raf-body { display: flex; flex: 1; min-height: 0; gap: 10px; padding: 10px; }
      .raf-body.stacked { flex-direction: column; }
      .raf-stage-card { flex: 1; min-width: 0; min-height: 0; display: flex; border-radius: 12px;
        border: 1px solid var(--dsw-alias-border-l2); overflow: hidden; background: #06090d;
        box-shadow: inset 0 0 0 1px rgba(255,255,255,.02), 0 10px 30px rgba(0,0,0,.35); }
      .raf-rail { width: 96px; flex-shrink: 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 12px; user-select: none;
        background: var(--dsw-alias-bg-layer-2); overflow-y: auto; padding: 8px 6px; margin-bottom: 0; }
      .raf-rail.bottom { width: auto; height: 96px; display: flex; flex-direction: row; align-items: center; gap: 8px;
        overflow-x: auto; overflow-y: hidden; margin: 0; }
      .raf-rail.bottom .raf-rail-head { flex: 0 0 auto; margin: 0 4px 0 0; align-self: center; }
      .raf-rail.bottom .raf-thumb { margin: 0; height: 72px; display: flex; align-items: center; width: 64px; }
      .raf-rail.bottom .raf-thumb img { max-height: 72px; object-fit: contain; }
      .raf-rail-head { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; margin-bottom: 6px;
        font-size: 12px; color: var(--dsw-alias-label-tertiary); }
      .raf-draft-select { width: 100%; border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-1);
        color: var(--dsw-alias-label-primary); border-radius: 5px; padding: 2px 4px; font-size: 12px; cursor: pointer; }
      .raf-draft-btn { border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
        font-size: 12px; padding: 1px 4px; border-radius: 4px; cursor: pointer; }
      .raf-draft-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .raf-draft-panel { position: absolute; left: 0; right: 0; top: 42px; bottom: 0; z-index: 25;
        display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--dsw-alias-bg-layer-1);
        border-top: 1px solid var(--dsw-alias-border-l1); overflow: auto; }
      .raf-draft-panel-head { display: flex; align-items: center; gap: 8px; }
      .raf-draft-list { display: flex; flex-direction: column; gap: 6px; overflow: auto; }
      .raf-draft-row { display: flex; align-items: center; gap: 4px; padding: 8px; border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2); cursor: pointer; }
      .raf-draft-row.on { border-color: var(--dsw-alias-brand-primary); }
      .raf-draft-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
      .raf-draft-main b { font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .raf-draft-main span { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
      .raf-thumb { position: relative; width: 76px; flex: 0 0 auto; margin: 0 auto 6px; border-radius: 6px;
        border: 1px solid var(--dsw-alias-border-l2); background: #0b1016; overflow: hidden; cursor: grab;
        touch-action: none; }
      .raf-thumb.dragging { opacity: .45; cursor: grabbing; }
      .raf-thumb.drop { outline: 2px dashed var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .raf-thumb:hover { border-color: var(--dsw-alias-border-l4); }
      .raf-thumb.sel { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
      .raf-thumb img { display: block; width: 100%; height: auto; max-height: 108px; object-fit: contain; }
      .raf-thumb .idx { position: absolute; left: 2px; top: 2px; padding: 0 4px; border-radius: 4px;
        background: rgba(0,0,0,.65); color: #fff; font-size: 12px; line-height: 14px; }
      .raf-thumb .del { position: absolute; right: 0; top: 0; width: 16px; height: 16px; padding: 0; border: 0;
        background: rgba(0,0,0,.65); color: #fff; font-size: 12px; line-height: 16px; cursor: pointer; }
      .raf-thumb .dot { position: absolute; right: 3px; bottom: 3px; width: 6px; height: 6px; border-radius: 50%; background: #ff1a1a; }
      .raf-thumb-empty { font-size: 12px; color: var(--dsw-alias-label-tertiary); text-align: center; padding: 8px 2px; white-space: pre-line; line-height: 1.6; }
      .raf-serial-inline { display: flex; align-items: center; gap: 6px; padding: 6px; flex-shrink: 0; user-select: none;
        margin: 8px 10px 0; border: 1px solid var(--dsw-alias-border-l2); border-radius: 10px;
        background: var(--dsw-alias-bg-layer-2); }
      .raf-serial-inline select { flex: 0 0 34%; min-width: 90px; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-radius: 5px; padding: 4px 6px; font-size: 12px; }
      .raf-serial-inline input { flex: 1; min-width: 60px; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); border-radius: 5px; padding: 4px 6px; font-size: 12px; }
      .raf-serial-inline .raf-btn { padding: 4px 8px; font-size: 12px; flex-shrink: 0; }
      .raf-serial { position: absolute; left: 0; right: 0; top: 36px; bottom: 0; z-index: 20;
        display: flex; flex-direction: column; gap: 8px; padding: 12px; background: var(--dsw-alias-bg-layer-1); overflow: auto; }
      .raf-serial-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
      .raf-serial input[type=text], .raf-serial input[type=password] { flex: 1; min-width: 120px;
        border: 1px solid var(--dsw-alias-border-l2); background: var(--dsw-alias-bg-layer-2);
        color: var(--dsw-alias-label-primary); border-radius: 6px; padding: 5px 8px; font-size: 12px; }
      .raf-serial select { flex: 1; min-width: 140px; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-primary); border-radius: 6px; padding: 5px 8px; font-size: 12px; }
      .raf-serial .raf-btn { padding: 5px 10px; font-size: 12px; }
      .raf-serial-status { display: inline-flex; align-items: center; gap: 5px; font-size: 11px; color: var(--dsw-alias-label-secondary); }
      .raf-serial-status i { width: 7px; height: 7px; border-radius: 50%; background: var(--dsw-alias-label-tertiary); }
      .raf-serial-status.ok i { background: var(--dsw-alias-state-success-primary); }
      .raf-serial-status.bad i { background: var(--dsw-alias-state-error-primary); }
      .raf-serial-status.busy i { background: var(--dsw-alias-state-warning-primary); }
      .raf-serial-log { flex: 0 0 auto; min-height: 52px; max-height: 180px; overflow: auto; margin: 0; padding: 8px; border-radius: 6px;
        background: #0b1016; color: var(--dsw-alias-label-secondary); font: 10.5px/1.5 ui-monospace, Menlo, monospace; white-space: pre-wrap; }
      .raf-serial-hint { font-size: 11px; color: var(--dsw-alias-label-tertiary); }
      .raf-resize { position: absolute; right: 0; bottom: 0; width: 18px; height: 18px; cursor: nwse-resize; z-index: 5; touch-action: none; user-select: none;
        background: linear-gradient(135deg, transparent 50%, var(--dsw-alias-label-tertiary) 50%); opacity: .6; }
    `

    function CameraChip() {
      const float = useFloatStore()
      const toggle = () => {
        if (float.open) {
          setFloat({ open: false, opening: false })
          return
        }
        // open with the selection from this session only; no scan => no device
        setFloat({ open: true, opening: false, device: float.device || '' })
      }

      return h(
        'button',
        {
          type: 'button',
          title: '四代机械臂：拍照 / 识字 / 标注（浮动窗口）',
          'aria-pressed': float.open,
          onClick: toggle,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 5,
            height: 24,
            padding: '0 8px',
            margin: 0,
            border: '1px solid ' + (float.open ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l1)'),
            borderRadius: 6,
            background: float.open ? 'var(--dsw-alias-brand-primary)' : 'transparent',
            color: float.open ? '#fff' : 'var(--dsw-alias-label-secondary)',
            font: 'inherit',
            fontSize: 12,
            lineHeight: 1,
            cursor: 'pointer',
            whiteSpace: 'nowrap',
          },
        },
        h(
          'svg',
          { width: 13, height: 13, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', 'aria-hidden': true },
          h('path', { d: 'M4 8h3l2-3h6l2 3h3v11H4z' }),
          h('circle', { cx: 12, cy: 13, r: 3.2 }),
        ),
        h('span', null, '四代机械臂'),
      )
    }

    function usePromptDialogs() {
      const [textDialog, setTextDialog] = React.useState(null)
      const [confirmDialog, setConfirmDialog] = React.useState(null)
      const askText = (title, value = '') => new Promise(resolve => setTextDialog({ title, value, resolve }))
      const askConfirm = text => new Promise(resolve => setConfirmDialog({ text, resolve }))
      const finishText = value => {
        const dialog = textDialog
        if (!dialog) return
        setTextDialog(null)
        dialog.resolve(value)
      }
      const finishConfirm = value => {
        const dialog = confirmDialog
        if (!dialog) return
        setConfirmDialog(null)
        dialog.resolve(value)
      }
      let node = null
      if (textDialog) {
        node = h(
          'div',
          { className: 'raf-modal', style: { position: 'fixed', zIndex: 100 } },
          h(
            'div',
            { className: 'raf-modal-box' },
            h('div', { className: 'raf-modal-title' }, textDialog.title),
            h('input', {
              className: 'raf-modal-input',
              autoFocus: true,
              value: textDialog.value,
              onPointerDown: event => event.stopPropagation(),
              onChange: event => setTextDialog(dialog => dialog ? { ...dialog, value: event.target.value } : dialog),
              onKeyDown: event => {
                if (event.key === 'Enter') { event.preventDefault(); finishText(textDialog.value) }
                if (event.key === 'Escape') { event.preventDefault(); finishText(null) }
              },
            }),
            h('div', { className: 'raf-modal-actions' },
              h('button', { className: 'raf-btn', type: 'button', onClick: () => finishText(null) }, '取消'),
              h('button', { className: 'raf-btn raf-btn-primary', type: 'button', onClick: () => finishText(textDialog.value) }, '确定')),
          ),
        )
      } else if (confirmDialog) {
        node = h(
          'div',
          { className: 'raf-modal', style: { position: 'fixed', zIndex: 100 } },
          h(
            'div',
            { className: 'raf-modal-box' },
            h('div', { className: 'raf-modal-title' }, '确认'),
            h('div', { className: 'raf-modal-text' }, confirmDialog.text),
            h('div', { className: 'raf-modal-actions' },
              h('button', { className: 'raf-btn', type: 'button', onClick: () => finishConfirm(false) }, '取消'),
              h('button', { className: 'raf-btn raf-btn-primary', type: 'button', onClick: () => finishConfirm(true) }, '确定')),
          ),
        )
      }
      return { askText, askConfirm, node }
    }

    function FloatingCamera(props) {
      const float = useFloatStore()
      const { askText, askConfirm, node: promptDialog } = usePromptDialogs()
      const device = float.device || ''
      const [pos, setPos] = React.useState(() => {
        try {
          const saved = JSON.parse(localStorage.getItem('robot-arm-float-pos') || 'null')
          if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y)) return saved
        } catch {}
        return { x: Math.max(20, window.innerWidth - 760), y: 70 }
      })
      const [size, setSize] = React.useState(() => {
        try {
          const saved = JSON.parse(localStorage.getItem('robot-arm-float-size') || 'null')
          if (saved && saved.w >= 360 && saved.h >= 320) return saved
        } catch {}
        return { w: 720, h: 560 }
      })
      const [drag, setDrag] = React.useState(null)
      const [frameKey, setFrameKey] = React.useState(0)
      const [loading, setLoading] = React.useState(false)
      const [failed, setFailed] = React.useState(false)
      const [frameError, setFrameError] = React.useState('')
      const [image, setImage] = React.useState(null)
      const [stage, setStage] = React.useState({ w: 0, h: 0 })
      const [tool, setTool] = React.useState('rect')
      const [shapes, setShapes] = React.useState([])
      const [undo, setUndo] = React.useState([])
      const [rot, setRot] = React.useState(0)
      const [draft, setDraft] = React.useState(null)
      const [sync, setSync] = React.useState(false)
      const [notice, setNotice] = React.useState('')
      const [devices, setDevices] = React.useState([])
      React.useEffect(() => {
        let alive = true
        fetch('/robot-arm/devices', { credentials: 'same-origin' })
          .then(response => response.json())
          .then(body => {
            if (!alive || !body || !body.ok || !Array.isArray(body.devices) || body.devices.length === 0) return
            const list = body.devices
            setDevices(previous => {
              const merged = new Map()
              for (const item of list) merged.set(item.id, item)
              for (const item of previous) merged.set(item.id, item)
              return [...merged.values()]
            })
            if (!device || !list.some(item => item.id === device)) setFloat({ device: list[0].id })
          })
          .catch(() => {})
        return () => { alive = false }
      }, [])
      const [scanBusy, setScanBusy] = React.useState(false)
      const [ocr, setOcr] = React.useState({ items: [], busy: false, error: '', done: false })
      const [busyMode, setBusyMode] = React.useState(null)
      const [hoverPoint, setHoverPoint] = React.useState(null)
      const [pressDot, setPressDot] = React.useState(null)
      const [selectedShape, setSelectedShape] = React.useState(-1)
      const moveShapeRef = React.useRef(null)
      const [ripples, setRipples] = React.useState([])
      const busyRef = React.useRef(false)
      const busyModeRef = React.useRef(null)
      const stageRef = React.useRef(null)
      const canvasRef = React.useRef(null)
      const pressRef = React.useRef(null)
      const loadedKeyRef = React.useRef(0)
      const preMoveRef = React.useRef(false)
      const refreshTimerRef = React.useRef(null)
      const [draftCards, setDraftCards] = React.useState([])
      const [drafts, setDrafts] = React.useState([])
      const [draftId, setDraftId] = React.useState('')
      const [draftPanelOpen, setDraftPanelOpen] = React.useState(false)
      const [draftVersion, setDraftVersion] = React.useState(0)
      const [editingCard, setEditingCard] = React.useState('')
      const [dragCard, setDragCard] = React.useState('')
      const [dropIndex, setDropIndex] = React.useState(null)
      const thumbDragRef = React.useRef(null)
      const [draftBusy, setDraftBusy] = React.useState(false)
      const [ocrRuntime, setOcrRuntime] = React.useState(null)
      const [pluginVersion, setPluginVersion] = React.useState('')
      const [pluginMode, setPluginMode] = React.useState('')
      const [updateVersion, setUpdateVersion] = React.useState('')
      const [updateHotReload, setUpdateHotReload] = React.useState({ available: false, error: '' })
      const [updateBusy, setUpdateBusy] = React.useState(false)
      const [updateDialog, setUpdateDialog] = React.useState(null)
      const [updateNotice, setUpdateNotice] = React.useState(() => {
        try {
          const saved = JSON.parse(localStorage.getItem('robot-arm-update-notice') || 'null')
          if (saved && saved.version) return saved
        } catch {}
        return null
      })
      React.useEffect(() => {
        let alive = true
        const refresh = () => {
          fetch('/robot-arm/version', { credentials: 'same-origin' })
            .then(response => response.json())
            .then(body => {
              if (!alive || !body || !body.ok) return
              const current = String(body.version || '')
              setPluginVersion(current)
              setPluginMode(String(body.mode || ''))
              const staged = body.update && body.update.status === 'staged' ? String(body.update.stagedVersion || '') : ''
              setUpdateVersion(staged)
              setUpdateHotReload({
                available: Boolean(body.update && body.update.hotReloadAvailable),
                error: String((body.update && body.update.hotReloadError) || ''),
              })
              try {
                const saved = JSON.parse(localStorage.getItem('robot-arm-update-notice') || 'null')
                const previous = localStorage.getItem('robot-arm-last-version') || ''
                const applied = body.update && body.update.appliedVersion ? String(body.update.appliedVersion) : ''
                const seenApplied = localStorage.getItem('robot-arm-applied-seen') || ''
                // Do not show a stale "applied" success for the old version while a newer version is staged.
                if (!staged && !saved?.version && current && applied && applied === current && seenApplied !== current) {
                  const notice = { version: current, from: previous, at: Date.now(), auto: true }
                  localStorage.setItem('robot-arm-update-notice', JSON.stringify(notice))
                  setUpdateNotice(notice)
                } else if (!staged && !saved?.version && previous && current && previous !== current) {
                  const notice = { version: current, from: previous, at: Date.now(), auto: true }
                  localStorage.setItem('robot-arm-update-notice', JSON.stringify(notice))
                  setUpdateNotice(notice)
                }
                if (current) localStorage.setItem('robot-arm-last-version', current)
              } catch {}
            })
            .catch(() => {})
        }
        refresh()
        const pending = Boolean((updateNotice && updateNotice.version && pluginVersion && pluginVersion !== updateNotice.version) || updateVersion)
        const timer = window.setInterval(refresh, pending ? 3000 : 300000)
        return () => { alive = false; window.clearInterval(timer) }
      }, [updateNotice?.version, pluginVersion, updateVersion])

      const [serialOpen, setSerialOpen] = React.useState(false)
      const [serialPorts, setSerialPorts] = React.useState([])
      const [serialPort, setSerialPort] = React.useState('')
      const [serialBusy, setSerialBusy] = React.useState(false)
      const [serialLog, setSerialLog] = React.useState('')
      const [serialRaw, setSerialRaw] = React.useState('')
      const [serialState, setSerialState] = React.useState('idle')
      const [driverInfo, setDriverInfo] = React.useState(null)
      const [driverBusy, setDriverBusy] = React.useState(false)
      const [showRaw, setShowRaw] = React.useState(false)
      const [showPassword, setShowPassword] = React.useState(false)
      const [wifiSsid, setWifiSsid] = React.useState(() => {
        try {
          return localStorage.getItem('robot-arm-wifi-ssid') || ''
        } catch {
          return ''
        }
      })
      const [wifiPassword, setWifiPassword] = React.useState('')

      React.useEffect(() => {
        localStorage.setItem('robot-arm-float-pos', JSON.stringify(pos))
      }, [pos])
      React.useEffect(() => {
        localStorage.setItem('robot-arm-float-size', JSON.stringify(size))
      }, [size])
      React.useEffect(() => () => {
        if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
      }, [])

      React.useEffect(() => {
        if (!drag) return undefined
        const previousUserSelect = document.body.style.userSelect
        document.body.style.userSelect = 'none'
        const prevent = event => event.preventDefault()
        window.addEventListener('selectstart', prevent)
        window.addEventListener('dragstart', prevent)
        const move = event => {
          if (drag.mode === 'move') {
            setPos({
              x: Math.min(window.innerWidth - 120, Math.max(0, drag.startX + event.clientX - drag.pointerX)),
              y: Math.min(window.innerHeight - 80, Math.max(0, drag.startY + event.clientY - drag.pointerY)),
            })
          } else {
            setSize({
              w: Math.max(360, Math.min(window.innerWidth - 40, drag.w + event.clientX - drag.pointerX)),
              h: Math.max(320, Math.min(window.innerHeight - 40, drag.h + event.clientY - drag.pointerY)),
            })
          }
        }
        const up = () => setDrag(null)
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
        return () => {
          document.body.style.userSelect = previousUserSelect
          window.removeEventListener('selectstart', prevent)
          window.removeEventListener('dragstart', prevent)
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
        }
      }, [drag])

      // load a fresh frame (fetch first so the real server error is visible, not just <img> onerror)
      React.useEffect(() => {
        if (!float.open || !device || !frameKey) return undefined
        if (loadedKeyRef.current === frameKey) return undefined
        loadedKeyRef.current = frameKey
        let cancelled = false
        let objectUrl = ''
        const finishBusy = () => {
          if (busyRef.current && busyModeRef.current === 'capture') {
            busyRef.current = false
            busyModeRef.current = null
            setBusyMode(null)
          }
        }
        const fail = message => {
          if (cancelled) return
          setFailed(true)
          setFrameError(String(message || ''))
          setLoading(false)
          if (floatStore.opening) setFloat({ opening: false })
          finishBusy()
        }
        setLoading(true)
        setFailed(false)
        setFrameError('')
        const preMove = preMoveRef.current ? '&preMove=1' : ''
        preMoveRef.current = false
        const url = `${IMAGE_ENDPOINT}?device=${encodeURIComponent(device)}&t=${frameKey}${preMove}`
        fetch(url, { credentials: 'same-origin' })
          .then(async response => {
            if (!response.ok) {
              const body = await response.json().catch(() => ({}))
              throw new Error(body.error || `HTTP ${response.status}`)
            }
            return response.blob()
          })
          .then(blob => {
            if (cancelled) return
            objectUrl = URL.createObjectURL(blob)
            const img = new window.Image()
            img.onload = () => {
              if (cancelled) { if (objectUrl) URL.revokeObjectURL(objectUrl); return }
              lastFrame = img
              setImage(img)
              setLoading(false)
              if (floatStore.opening) setFloat({ opening: false })
              finishBusy()
              if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = '' }
            }
            img.onerror = () => {
              if (objectUrl) { URL.revokeObjectURL(objectUrl); objectUrl = '' }
              fail('图片解码失败')
            }
            img.src = objectUrl
          })
          .catch(error => fail(error?.message ?? error))
        return () => {
          cancelled = true
          if (objectUrl) URL.revokeObjectURL(objectUrl)
        }
      }, [float.open, device, frameKey])

      React.useEffect(() => {
        if (!float.open || image) return
        if (lastFrame) setImage(lastFrame)
      }, [float.open, image])

      // reopening with the previous frame is instant: stop the chip spinner now
      React.useEffect(() => {
        if (float.open && image && floatStore.opening) setFloat({ opening: false })
      }, [float.open, image])

      // track stage size
      React.useEffect(() => {
        const node = stageRef.current
        if (!node || !float.open) return undefined
        const measure = () => setStage({ w: node.clientWidth, h: node.clientHeight })
        measure()
        if (!window.ResizeObserver) return undefined
        const observer = new window.ResizeObserver(measure)
        observer.observe(node)
        return () => observer.disconnect()
      }, [float.open])

      const layout = () => {
        if (!image || stage.w < 2 || stage.h < 2) return null
        const w = image.naturalWidth || image.width
        const h = image.naturalHeight || image.height
        if (!w || !h) return null
        const scale = Math.min(stage.w / (rot ? h : w), stage.h / (rot ? w : h))
        const dw = Math.max(1, Math.round((rot ? h : w) * scale))
        const dh = Math.max(1, Math.round((rot ? w : h) * scale))
        return { w, h, scale, dw, dh }
      }

      // paint image + annotations + OCR boxes
      React.useEffect(() => {
        const canvas = canvasRef.current
        const info = layout()
        if (!canvas || !info) return
        const dpr = Math.min(2, window.devicePixelRatio || 1)
        canvas.width = Math.round(info.dw * dpr)
        canvas.height = Math.round(info.dh * dpr)
        canvas.style.width = `${info.dw}px`
        canvas.style.height = `${info.dh}px`
        const g = canvas.getContext('2d')
        g.setTransform(dpr, 0, 0, dpr, 0, 0)
        g.clearRect(0, 0, info.dw, info.dh)
        g.save()
        g.translate(info.dw / 2, info.dh / 2)
        if (rot) g.rotate(-Math.PI / 2)
        const iw = info.w * info.scale
        const ih = info.h * info.scale
        g.drawImage(image, -iw / 2, -ih / 2, iw, ih)
        // thin frame around the captured screen so its edge reads clearly
        g.save()
        g.strokeStyle = 'rgba(255, 45, 45, 0.85)'
        g.lineWidth = 3
        g.strokeRect(-iw / 2, -ih / 2, iw, ih)
        g.restore()
        const line = Math.max(2, info.dw / 300) / info.scale
        const toX = nx => (nx - 0.5) * iw
        const toY = ny => (ny - 0.5) * ih
        const drawShape = (shape, index, selected) => {
          const x1 = toX(shape.x1)
          const y1 = toY(shape.y1)
          const x2 = toX(shape.x2)
          const y2 = toY(shape.y2)
          g.save()
          g.strokeStyle = shape.color || '#ff1a1a'
          g.fillStyle = (shape.color || '#ff1a1a') + '22'
          g.lineWidth = line
          if (shape.type === 'arrow') {
            g.beginPath()
            g.moveTo(x1, y1)
            g.lineTo(x2, y2)
            g.stroke()
            const angle = Math.atan2(y2 - y1, x2 - x1)
            const head = Math.max(10, info.dw / 40) / info.scale
            g.beginPath()
            g.moveTo(x2, y2)
            g.lineTo(x2 - head * Math.cos(angle - 0.4), y2 - head * Math.sin(angle - 0.4))
            g.lineTo(x2 - head * Math.cos(angle + 0.4), y2 - head * Math.sin(angle + 0.4))
            g.closePath()
            g.fillStyle = shape.color || '#ff1a1a'
            g.fill()
          } else {
            const x = Math.min(x1, x2)
            const y = Math.min(y1, y2)
            g.fillRect(x, y, Math.abs(x2 - x1), Math.abs(y2 - y1))
            g.strokeRect(x, y, Math.abs(x2 - x1), Math.abs(y2 - y1))
          }
          if (selected) {
            const x = Math.min(x1, x2)
            const y = Math.min(y1, y2)
            const w = Math.abs(x2 - x1)
            const h = Math.abs(y2 - y1)
            g.save()
            g.setLineDash([5, 4])
            g.strokeStyle = '#ffffff'
            g.lineWidth = 1.5
            g.strokeRect(x, y, w, h)
            g.setLineDash([])
            const handle = 7
            g.fillStyle = '#ffffff'
            g.fillRect(x - handle / 2, y - handle / 2, handle, handle)
            g.fillRect(x + w - handle / 2, y - handle / 2, handle, handle)
            g.fillRect(x - handle / 2, y + h - handle / 2, handle, handle)
            g.fillRect(x + w - handle / 2, y + h - handle / 2, handle, handle)
            g.restore()
          }
          g.restore()
        }
        shapes.forEach((shape, index) => drawShape(shape, index, index === selectedShape))
        if (draft) drawShape(draft, -1, false)
        ocr.items.forEach((item, index) => {
          const picked = ocr.selected === index
          g.save()
          g.strokeStyle = picked ? '#ffffff' : '#ff1a1a'
          g.lineWidth = (picked ? Math.max(4, info.dw / 180) : Math.max(2.5, info.dw / 240)) / info.scale
          const x1 = toX(item.x1)
          const y1 = toY(item.y1)
          const x2 = toX(item.x2)
          const y2 = toY(item.y2)
          g.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1))
          g.restore()
        })
        g.restore()
        // annotation intent labels stay upright even when the picture is rotated
        g.save()
        g.font = '11px "PingFang SC", "Microsoft YaHei", sans-serif'
        g.textBaseline = 'middle'
        shapes.forEach((shape, index) => {
          const u = (shape.x1 - 0.5) * iw
          const v = (shape.y1 - 0.5) * ih
          const sx = rot ? info.dw / 2 + v : info.dw / 2 + u
          const sy = rot ? info.dh / 2 - u : info.dh / 2 + v
          const bx = Math.max(10, Math.min(info.dw - 10, sx))
          const by = Math.max(10, Math.min(info.dh - 10, sy))
          g.save()
          g.fillStyle = '#ff1a1a'
          g.beginPath()
          g.arc(bx, by, 9, 0, Math.PI * 2)
          g.fill()
          g.fillStyle = '#ffffff'
          g.font = 'bold 11px "PingFang SC", "Microsoft YaHei", sans-serif'
          g.textAlign = 'center'
          g.textBaseline = 'middle'
          g.fillText(String(index + 1), bx, by)
          g.restore()
        })
        shapes.forEach((shape, index) => {
          if (!shape.label) return
          const u = (shape.x1 - 0.5) * iw
          const v = (shape.y1 - 0.5) * ih
          const sx = rot ? info.dw / 2 + v : info.dw / 2 + u
          const sy = rot ? info.dh / 2 - u : info.dh / 2 + v
          const text = String(shape.label)
          const width = g.measureText(text).width + 10
          const x = Math.max(4, Math.min(info.dw - width - 4, sx))
          const y = Math.max(12, Math.min(info.dh - 10, sy - 12))
          g.fillStyle = 'rgba(0,0,0,.72)'
          g.fillRect(x, y - 8, width, 16)
          g.fillStyle = '#ffffff'
          g.fillText(text, x + 5, y)
        })
        g.restore()
      }, [image, shapes, draft, ocr.items, ocr.selected, rot, stage, selectedShape])

      const loadDraft = async wanted => {
        if (!device) {
          setDraftCards([])
          setDrafts([])
          setDraftId('')
          return
        }
        try {
          const listResponse = await fetch(`/robot-arm/drafts?device=${encodeURIComponent(device)}`, { credentials: 'same-origin' })
          const listBody = await listResponse.json().catch(() => ({}))
          if (!listResponse.ok || listBody.ok === false) throw new Error(listBody.error || `HTTP ${listResponse.status}`)
          const list = Array.isArray(listBody.drafts) ? listBody.drafts : []
          setDrafts(list)
          let saved = ''
          try {
            saved = localStorage.getItem(`robot-arm-draft-${device}`) || ''
          } catch {}
          let pick = wanted || draftId
          if (!pick || !list.some(item => item.id === pick)) {
            pick = list.some(item => item.id === saved) ? saved : (list[0]?.id || '')
          }
          if (!pick) {
            setDraftId('')
            setDraftCards([])
            setDraftVersion(Date.now())
            return
          }
          setDraftId(pick)
          try {
            localStorage.setItem(`robot-arm-draft-${device}`, pick)
          } catch {}
          const response = await fetch(`/robot-arm/draft?device=${encodeURIComponent(device)}&draft=${encodeURIComponent(pick)}`, { credentials: 'same-origin' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setDraftCards(Array.isArray(body.cards) ? body.cards : [])
          setDraftVersion(Date.now())
        } catch (error) {
          setNotice(String(error?.message ?? error))
        }
      }

      React.useEffect(() => {
        if (!float.open) return
        loadDraft()
      }, [float.open, device])

      React.useEffect(() => {
        if (!dragCard) return undefined
        const previousUserSelect = document.body.style.userSelect
        document.body.style.userSelect = 'none'
        return () => {
          document.body.style.userSelect = previousUserSelect
        }
      }, [dragCard])

      // mirror the current canvas to the host so the agent can look on demand
      React.useEffect(() => {
        if (!float.open || !device || !image) return undefined
        const timer = window.setTimeout(() => {
          const canvas = canvasRef.current
          if (!canvas || !canvas.width || !canvas.height) return
          try {
            const data = canvas.toDataURL('image/jpeg', 0.9)
            fetch('/robot-arm/stage/push', {
              method: 'POST',
              credentials: 'same-origin',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                device,
                image: data,
                width: canvas.width,
                height: canvas.height,
                annotations: shapes.length,
                labels: shapes.filter(shape => shape.label).map(shape => shape.label),
                ocr: Array.isArray(ocr.items) ? ocr.items.length : 0,
                rotated: Boolean(rot),
              }),
            }).catch(() => {})
          } catch {}
        }, 700)
        return () => window.clearTimeout(timer)
      }, [float.open, device, image, shapes, ocr.items, rot])

      React.useEffect(() => {
        if (!float.open) return undefined
        let cancelled = false
        let timer = null
        const poll = async () => {
          try {
            const response = await fetch('/robot-arm/ocr/runtime', { credentials: 'same-origin' })
            const body = await response.json().catch(() => ({}))
            if (cancelled) return
            setOcrRuntime(body)
            const active = body?.install?.state === 'downloading' || body?.install?.state === 'fetching'
            if (active) timer = window.setTimeout(poll, 2000)
          } catch {}
        }
        poll()
        return () => {
          cancelled = true
          if (timer) window.clearTimeout(timer)
        }
      }, [float.open])

      React.useEffect(() => {
        if (!float.open || selectedShape < 0) return undefined
        const onKey = event => {
          if (event.key !== 'Delete' && event.key !== 'Backspace') return
          const active = document.activeElement
          if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA' || active.isContentEditable)) return
          event.preventDefault()
          setUndo(stack => [...stack, shapes])
          const next = shapes.filter((_, index) => index !== selectedShape)
          setShapes(next)
          setSelectedShape(-1)
          autoSaveCard(next)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [float.open, selectedShape, shapes])

      if (!float.open) return null

      const pointFromEvent = event => {
        const canvas = canvasRef.current
        const info = layout()
        if (!canvas || !info) return null
        const rect = canvas.getBoundingClientRect()
        const px = event.clientX - rect.left
        const py = event.clientY - rect.top
        const dx = px - info.dw / 2
        const dy = py - info.dh / 2
        const u = rot ? -dy / info.scale : dx / info.scale
        const v = rot ? dx / info.scale : dy / info.scale
        return {
          x: Math.max(0, Math.min(1, (u + info.w / 2) / info.w)),
          y: Math.max(0, Math.min(1, (v + info.h / 2) / info.h)),
        }
      }

      const shapeAt = point => {
        for (let index = shapes.length - 1; index >= 0; index -= 1) {
          const shape = shapes[index]
          if (!shape) continue
          if (shape.type === 'point') {
            if (Math.hypot(point.x - shape.x1, point.y - shape.y1) < 0.02) return index
            continue
          }
          const x1 = Math.min(shape.x1, shape.x2)
          const x2 = Math.max(shape.x1, shape.x2)
          const y1 = Math.min(shape.y1, shape.y2)
          const y2 = Math.max(shape.y1, shape.y2)
          if (point.x >= x1 && point.x <= x2 && point.y >= y1 && point.y <= y2) return index
        }
        return -1
      }

      const handleAt = point => {
        if (selectedShape < 0) return null
        const shape = shapes[selectedShape]
        if (!shape) return null
        const corners = [
          ['nw', shape.x1, shape.y1],
          ['ne', shape.x2, shape.y1],
          ['sw', shape.x1, shape.y2],
          ['se', shape.x2, shape.y2],
        ]
        for (const [corner, x, y] of corners) {
          if (Math.hypot(point.x - x, point.y - y) < 0.025) return corner
        }
        return null
      }

      const clamp01 = value => Math.max(0, Math.min(1, value))

      const onDown = event => {
        const point = pointFromEvent(event)
        if (!point) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        pressRef.current = { x: event.clientX, y: event.clientY, point }
        if (!sync) {
          const corner = handleAt(point)
          if (corner) {
            moveShapeRef.current = { mode: 'resize', corner, index: selectedShape, start: point, origin: { ...shapes[selectedShape] }, moved: false, undoPushed: false }
            return
          }
          const hit = shapeAt(point)
          if (hit >= 0) {
            setSelectedShape(hit)
            moveShapeRef.current = { mode: 'move', index: hit, start: point, origin: { ...shapes[hit] }, moved: false, undoPushed: false }
            return
          }
          setSelectedShape(-1)
        }
        if (sync) {
          // remote mode starts as a dot; it becomes an arrow once the pointer moves
          const rect = stageRef.current?.getBoundingClientRect()
          setPressDot(rect ? { left: event.clientX - rect.left, top: event.clientY - rect.top } : null)
          setDraft(null)
        } else {
          setDraft({ type: tool, x1: point.x, y1: point.y, x2: point.x, y2: point.y, color: '#ff1a1a' })
        }
      }
      const onMove = event => {
        const moving = moveShapeRef.current
        if (moving) {
          const point = pointFromEvent(event)
          if (point) {
            const dx = point.x - moving.start.x
            const dy = point.y - moving.start.y
            if (!moving.undoPushed && Math.abs(dx) + Math.abs(dy) > 0.003) {
              moving.undoPushed = true
              moving.moved = true
              setUndo(stack => [...stack, shapes])
            }
            if (!moving.moved) return
            if (moving.mode === 'resize') {
              const origin = moving.origin
              let x1 = origin.x1
              let y1 = origin.y1
              let x2 = origin.x2
              let y2 = origin.y2
              if (moving.corner.includes('w')) x1 = clamp01(point.x)
              if (moving.corner.includes('e')) x2 = clamp01(point.x)
              if (moving.corner.includes('n')) y1 = clamp01(point.y)
              if (moving.corner.includes('s')) y2 = clamp01(point.y)
              if (Math.abs(x2 - x1) < 0.01) x2 = clamp01(x1 + 0.01)
              if (Math.abs(y2 - y1) < 0.01) y2 = clamp01(y1 + 0.01)
              setShapes(current => current.map((shape, index) => index === moving.index ? { ...origin, x1, y1, x2, y2 } : shape))
              return
            }
            setShapes(current => current.map((shape, index) => index === moving.index
              ? {
                  ...moving.origin,
                  x1: clamp01(moving.origin.x1 + dx),
                  y1: clamp01(moving.origin.y1 + dy),
                  x2: clamp01(moving.origin.x2 + dx),
                  y2: clamp01(moving.origin.y2 + dy),
                }
              : shape))
          }
          return
        }
        const press = pressRef.current
        if (sync && press) {
          if (draft) {
            const point = pointFromEvent(event)
            if (point) setDraft(current => (current ? { ...current, x2: point.x, y2: point.y } : current))
            return
          }
          if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > 3) {
            const point = pointFromEvent(event)
            setPressDot(null)
            if (point) setDraft({ type: 'arrow', x1: press.point.x, y1: press.point.y, x2: point.x, y2: point.y, color: '#00e5ff' })
          }
          return
        }
        if (!draft) return
        const point = pointFromEvent(event)
        if (point) setDraft(current => (current ? { ...current, x2: point.x, y2: point.y } : current))
      }
      const onUp = event => {
        if (moveShapeRef.current) {
          const { moved: movedShape, mode } = moveShapeRef.current
          moveShapeRef.current = null
          if (movedShape) {
            if (!editingCard) setNotice(mode === 'resize' ? '已调整标注大小' : '已移动标注')
            autoSaveCard()
          }
          return
        }
        const press = pressRef.current
        pressRef.current = null
        if (!press) {
          setDraft(null)
          return
        }
        const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y) > 3
        const point = pointFromEvent(event)
        const shape = draft
        setDraft(null)
        if (!moved && point && Array.isArray(ocr.items) && ocr.items.length > 0) {
          let hit = -1
          for (let index = ocr.items.length - 1; index >= 0; index -= 1) {
            const item = ocr.items[index]
            if (point.x >= item.x1 && point.x <= item.x2 && point.y >= item.y1 && point.y <= item.y2) {
              hit = index
              break
            }
          }
          setOcr(current => ({ ...current, selected: hit }))
        }
        if (sync) {
          setPressDot(null)
          if (!moved) {
            const rect = stageRef.current?.getBoundingClientRect()
            if (rect) {
              const ripple = { id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, left: press.x - rect.left, top: press.y - rect.top }
              setRipples(list => [...list, ripple])
              window.setTimeout(() => setRipples(list => list.filter(item => item.id !== ripple.id)), 650)
            }
          }
          // sync mode turns gestures into real actions: click to tap, drag to swipe
          const action = moved && point
            ? { action: 'drag', x1: press.point.x, y1: press.point.y, x2: point.x, y2: point.y }
            : { action: 'click', x: press.point.x, y: press.point.y }
          fetch(ACTION_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ device, ...action }),
          })
            .then(response => response.json().catch(() => ({})))
            .then(body => {
              if (body.ok === false) throw new Error(String(body.error || '远程控制失败'))
              // batch the actions: one capture after the user stops, not one per gesture
              if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current)
              refreshTimerRef.current = setTimeout(() => {
                refreshTimerRef.current = null
                preMoveRef.current = true
                setFrameKey(Date.now())
              }, 2500)
            })
            .catch(error => setNotice(String(error?.message ?? error)))
          return
        }
        if (shape) {
          setUndo(stack => [...stack, shapes])
          if (Math.abs(shape.x2 - shape.x1) > 0.01 || Math.abs(shape.y2 - shape.y1) > 0.01) {
            setShapes(current => [...current, shape])
          }
        }
      }

      // Plugin uses the firmware default API key (admin); no key-confirmation dialog.
      // If a device uses a custom key, configure devices[].apiKey in the plugin config.
      const ensureDeviceAuth = async wanted => {
        const response = await fetch(`/robot-arm/state?device=${encodeURIComponent(wanted)}`, { credentials: 'same-origin' })
        const body = await response.json().catch(() => ({}))
        if (response.ok && body.ok !== false) return
        throw new Error(String(body.error || `HTTP ${response.status}`))
      }

      const scan = async () => {
        setScanBusy(true)
        setNotice('')
        try {
          const response = await fetch(SCAN_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          const list = Array.isArray(body.devices) ? body.devices : []
          setDevices(list)
          if (list.length) {
            const target = list.some(item => item.id === device) ? device : list[0].id
            setFloat({ device: target })
            // scanning only lists/selects; the frame is taken when the user asks
            // (device auth uses the firmware default admin; no prompt)
            setNotice(`发现 ${list.length} 台设备，点「拍照」取画面`)
          } else {
            setNotice('没有扫描到设备')
          }
        } catch (error) {
          setNotice(String(error?.message ?? error))
        } finally {
          setScanBusy(false)
        }
      }

      const confirmUpdateNotice = () => {
        try {
          localStorage.removeItem('robot-arm-update-notice')
          if (updateNotice?.version) localStorage.setItem('robot-arm-applied-seen', String(updateNotice.version))
        } catch {}
        setUpdateNotice(null)
        setUpdateVersion('')
      }

      const manualUpdate = async () => {
        if (updateBusy) return
        setUpdateBusy(true)
        setUpdateDialog(null)
        try {
          const response = await fetch('/robot-arm/update', { method: 'POST', credentials: 'same-origin' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          if (body.error) throw new Error(String(body.error))
          if (body.update) {
            const version = String(body.stagedVersion || body.staged || '')
            if (version) {
              setUpdateVersion(version)
              if (body.status) setUpdateHotReload({
                available: Boolean(body.status.hotReloadAvailable),
                error: String(body.status.hotReloadError || ''),
              })
              const notice = { version, from: pluginVersion, at: Date.now(), manual: true }
              try { localStorage.setItem('robot-arm-update-notice', JSON.stringify(notice)) } catch {}
              setUpdateNotice(notice)
              setUpdateDialog(null)
            } else {
              setUpdateDialog({ title: '客户端升级', text: '新版本已安装，正在热加载；稍后刷新页面。' })
            }
          } else if (body.reason) {
            setUpdateDialog({ title: '客户端升级', text: body.reason === 'dev-mode' ? '当前是开发模式构建，不执行自动升级。' : `当前未执行升级：${body.reason}` })
          } else {
            setUpdateDialog({ title: '客户端升级', text: `当前已是最新版本 v${body.current || pluginVersion}。` })
          }
        } catch (error) {
          setUpdateDialog({ title: '客户端升级失败', text: String(error?.message ?? error) })
        } finally {
          setUpdateBusy(false)
        }
      }

      const capture = async () => {
        if (busyRef.current) return
        setSelectedShape(-1)
        if (!device) {
          setNotice('没有选择机械臂：请先点「扫描」并选择设备')
          return
        }
        busyRef.current = true
        busyModeRef.current = 'capture'
        setBusyMode('capture')
        setNotice('')
        setFailed(false)
        try {
          await ensureDeviceAuth(device)
        } catch (error) {
          setFailed(true)
          setFrameError(String(error?.message ?? error))
          busyRef.current = false
          busyModeRef.current = null
          setBusyMode(null)
          return
        }
        setShapes([])
        setUndo([])
        setOcr({ items: [], busy: false, error: '', done: false })
        // one capture: the image route shoots once and hands back the JPEG.
        // preMove parks the arm at (0,0) so it does not block the lens.
        preMoveRef.current = true
        setFrameKey(Date.now())
      }

      const runOcr = async () => {
        if (busyRef.current) return
        if (!device) {
          setNotice('没有选择机械臂：请先点「扫描」并选择设备')
          return
        }
        busyRef.current = true
        busyModeRef.current = 'ocr'
        setBusyMode('ocr')
        setOcr({ items: [], busy: true, error: '', done: false })
        try {
          if (!image) await ensureDeviceAuth(device)
          let payload = { device, preMove: true }
          if (image) {
            // OCR exactly what the user is looking at: no extra device capture
            const canvas = document.createElement('canvas')
            canvas.width = image.naturalWidth
            canvas.height = image.naturalHeight
            canvas.getContext('2d').drawImage(image, 0, 0)
            payload = { device, image: canvas.toDataURL('image/jpeg', 0.92) }
          }
          const response = await fetch(OCR_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          let source = image
          if (typeof body.imageData === 'string' && body.imageData.length > 0) {
            const shot = await new Promise(resolve => {
              const img = new window.Image()
              img.onload = () => resolve(img)
              img.onerror = () => resolve(null)
              img.src = `data:image/jpeg;base64,${body.imageData}`
            })
            if (shot) {
              lastFrame = shot
              setImage(shot)
              source = shot
            }
          }
          const w = source ? source.naturalWidth : 0
          const h = source ? source.naturalHeight : 0
          const items = (Array.isArray(body.items) ? body.items : []).map(item => {
            let box = item.box
            if (Array.isArray(box) && box.length >= 2) {
              const xs = box.map(p => Number(p[0]))
              const ys = box.map(p => Number(p[1]))
              let x1 = Math.min(...xs)
              let x2 = Math.max(...xs)
              let y1 = Math.min(...ys)
              let y2 = Math.max(...ys)
              if (Math.max(x2, y2) > 1.0001 && w && h) {
                x1 /= w
                x2 /= w
                y1 /= h
                y2 /= h
              }
              return { x1, y1, x2, y2, text: String(item.text || '') }
            }
            if (typeof item.x === 'number' && typeof item.y === 'number') {
              const x = item.x > 1 && w ? item.x / w : item.x
              const y = item.y > 1 && h ? item.y / h : item.y
              const ww = item.w > 1 && w ? item.w / w : item.w || 0
              const hh = item.h > 1 && h ? item.h / h : item.h || 0
              return { x1: x, y1: y, x2: x + ww, y2: y + hh, text: String(item.text || '') }
            }
            return null
          }).filter(item => item && item.x2 > item.x1 && item.y2 > item.y1)
          setOcr({ items, busy: false, error: '', done: true, engine: body.engine || 'local', ms: body.ms || 0 })
        } catch (error) {
          setOcr({ items: [], busy: false, error: String(error?.message ?? error), done: true })
        } finally {
          busyRef.current = false
          busyModeRef.current = null
          setBusyMode(null)
        }
      }

      const draftImageUrl = card =>
        `/robot-arm/draft/image?device=${encodeURIComponent(device)}&draft=${encodeURIComponent(draftId)}&card=${encodeURIComponent(card.id)}&t=${draftVersion}`

      const appendDraft = async () => {
        if (!device) {
          setNotice('没有选择机械臂：请先点「扫描」并选择设备')
          return
        }
        if (!image) {
          setNotice('先拍照再存草稿')
          return
        }
        const remark = ''
        setDraftBusy(true)
        try {
          const canvas = document.createElement('canvas')
          canvas.width = image.naturalWidth
          canvas.height = image.naturalHeight
          canvas.getContext('2d').drawImage(image, 0, 0)
          const response = await fetch('/robot-arm/draft/append', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              device,
              draft: draftId,
              image: canvas.toDataURL('image/jpeg', 0.92),
              width: image.naturalWidth,
              height: image.naturalHeight,
              remark,
              annotations: shapes,
            }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setEditingCard('')
          setShapes([])
          setUndo([])
          await loadDraft()
          setNotice(`✓ 已加入草稿 #${body.count}`)
        } catch (error) {
          setNotice(String(error?.message ?? error))
        } finally {
          setDraftBusy(false)
        }
      }

      const selectDraftCard = async card => {
        let target = card
        try {
          const response = await fetch(`/robot-arm/draft?device=${encodeURIComponent(device)}&draft=${encodeURIComponent(draftId)}`, { credentials: 'same-origin' })
          const body = await response.json().catch(() => ({}))
          const fresh = (Array.isArray(body.cards) ? body.cards : []).find(item => item.id === card.id)
          if (fresh) target = fresh
        } catch {}
        const img = new window.Image()
        img.onload = () => {
          lastFrame = img
          setImage(img)
          setShapes(JSON.parse(JSON.stringify(Array.isArray(target.annotations) ? target.annotations : [])))
          setSelectedShape(-1)
          setUndo([])
          setEditingCard(target.id)
          setOcr({ items: [], busy: false, error: '', done: false })
          setNotice(`查看草稿 #${target.index + 1}${target.remark ? ` · ${target.remark}` : ''}`)
        }
        img.onerror = () => setNotice('草稿图片读取失败')
        img.src = draftImageUrl(target)
      }

      const autoSaveCard = async (nextShapes = shapes) => {
        if (!editingCard || !device || !draftId) return
        try {
          const response = await fetch('/robot-arm/draft/update', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ device, draft: draftId, card: editingCard, annotations: nextShapes }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setDraftCards(list => list.map(item => item.id === editingCard ? { ...item, annotations: nextShapes } : item))
          setDraftVersion(Date.now())
        } catch (error) {
          setNotice(`自动保存失败：${String(error?.message ?? error)}`)
        }
      }

      const deleteDraftCard = async card => {
        if (!(await askConfirm(`删除草稿第 ${card.index + 1} 张？`))) return
        try {
          const response = await fetch(`/robot-arm/draft/card?device=${encodeURIComponent(device)}&draft=${encodeURIComponent(draftId)}&card=${encodeURIComponent(card.id)}`, {
            method: 'DELETE',
            credentials: 'same-origin',
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          if (editingCard === card.id) {
            setEditingCard('')
            setShapes([])
          }
          await loadDraft()
          setNotice(`已删除草稿 #${card.index + 1}`)
        } catch (error) {
          setNotice(String(error?.message ?? error))
        }
      }

      const selectDraft = async id => {
        setDraftPanelOpen(false)
        if (!id || id === draftId) return
        setDraftId(id)
        await loadDraft(id)
      }

      const createDraft = async () => {
        if (!device) {
          setNotice('没有选择机械臂')
          return
        }
        const name = await askText('新草稿名', `草稿 ${drafts.length + 1}`)
        if (name === null) return
        try {
          const response = await fetch('/robot-arm/drafts', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ device, name }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          await loadDraft(body.draft?.id)
          setNotice(`已新建草稿「${body.draft?.name || name}」`)
        } catch (error) {
          setNotice(String(error?.message ?? error))
        }
      }

      const renameDraft = async draft => {
        const name = await askText('重命名草稿', draft.name)
        if (name === null) return
        try {
          const response = await fetch('/robot-arm/drafts/rename', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ device, id: draft.id, name }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          await loadDraft(draft.id)
          setNotice('已重命名')
        } catch (error) {
          setNotice(String(error?.message ?? error))
        }
      }

      const duplicateDraft = async draft => {
        try {
          const response = await fetch('/robot-arm/drafts/duplicate', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ device, id: draft.id }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          await loadDraft(body.draft?.id)
          setNotice(`已复制为「${body.draft?.name || '副本'}」`)
        } catch (error) {
          setNotice(String(error?.message ?? error))
        }
      }

      const deleteDraft = async draft => {
        if (!(await askConfirm(`删除草稿「${draft.name}」及其 ${draft.count} 张图？`))) return
        try {
          const response = await fetch(`/robot-arm/drafts?device=${encodeURIComponent(device)}&id=${encodeURIComponent(draft.id)}`, {
            method: 'DELETE',
            credentials: 'same-origin',
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          await loadDraft()
          setNotice('已删除草稿')
        } catch (error) {
          setNotice(String(error?.message ?? error))
        }
      }

      const loadSerialPorts = async () => {
        setSerialBusy(true)
        try {
          const response = await fetch('/robot-arm/serial/ports', { credentials: 'same-origin' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          const list = Array.isArray(body.ports) ? body.ports : []
          setSerialPorts(list)
          if (list.length === 0) {
            setNotice('没发现 USB 串口：插好线后重新点「串口」')
            return
          }
          let remembered = ''
          try {
            remembered = localStorage.getItem('robot-arm-serial-port') || ''
          } catch {}
          const want = serialPort || remembered
          setSerialPort(list.some(item => item.path === want) ? want : list[0].path)
        } catch (error) {
          setNotice(String(error?.message ?? error))
        } finally {
          setSerialBusy(false)
        }
      }

      const checkDriver = async () => {
        setDriverBusy(true)
        try {
          const response = await fetch('/robot-arm/serial/driver', { credentials: 'same-origin' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setDriverInfo(body)
        } catch (error) {
          setDriverInfo({ error: String(error?.message ?? error), items: [], missing: [], chips: [] })
        } finally {
          setDriverBusy(false)
        }
      }

      const fixDriver = async () => {
        const missing = driverInfo && Array.isArray(driverInfo.items) ? driverInfo.items.filter(item => !item.bound) : []
        const module = missing[0]?.module || 'ch341'
        setDriverBusy(true)
        setNotice(`正在加载 ${module} 驱动…`)
        try {
          const response = await fetch('/robot-arm/serial/driver/fix', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ module }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          if (body.ok) {
            setNotice('驱动已加载，重新扫描串口…')
            await checkDriver()
            await loadSerialPorts()
          } else {
            setNotice(String(body.hint || '驱动加载失败，需要管理员权限'))
          }
        } catch (error) {
          setNotice(`加载驱动失败：${String(error?.message ?? error)}`)
        } finally {
          setDriverBusy(false)
        }
      }

      const writeWifi = async () => {
        if (!serialPort) {
          setNotice('先选择串口')
          return
        }
        if (!wifiSsid.trim() || !wifiPassword.trim()) {
          setNotice('SSID 和密码都要填')
          return
        }
        const ssid = wifiSsid.trim()
        setSerialBusy(true)
        setSerialOpen(false)
        setNotice('正在写入 WiFi…')
        try {
          const response = await fetch('/robot-arm/serial/wifi', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ port: serialPort, ssid, password: wifiPassword.trim() }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          if (body.ok) {
            try {
              localStorage.setItem('robot-arm-wifi-ssid', ssid)
            } catch {}
            setWifiPassword('')
            setNotice(`✓ 已写入「${ssid}」，设备重启中…`)
            window.setTimeout(() => { scan() }, 8000)
          } else {
            setNotice('设备没有回 OK，未确认写入')
            setSerialOpen(true)
          }
        } catch (error) {
          setNotice(`写入失败：${String(error?.message ?? error)}`)
          setSerialOpen(true)
        } finally {
          setSerialBusy(false)
        }
      }

      const openSerialPanel = () => {
        if (serialOpen) {
          setSerialOpen(false)
          return
        }
        setSerialOpen(true)
        checkDriver()
        loadSerialPorts()
      }

      const railBottom = Boolean(rot)

      return h(
        'div',
        {
          className: 'raf-window',
          style: { left: `${pos.x}px`, top: `${pos.y}px`, width: `${size.w}px`, height: `${size.h}px` },
        },
        h('style', null, floatCss),
        promptDialog,
        updateNotice
          ? h(
              'div',
              { className: 'raf-modal' },
              h(
                'div',
                { className: 'raf-modal-box' },
                h('div', { className: 'raf-modal-title' }, '客户端升级'),
                h('div', { className: 'raf-modal-text' },
                  pluginVersion && String(pluginVersion).localeCompare(String(updateNotice.version), undefined, { numeric: true }) >= 0
                    ? `升级成功，当前版本 v${pluginVersion}。\n点击「确定」关闭提示。`
                    : updateHotReload.error
                      ? `新版本 v${updateNotice.version} 已安装，但热加载失败：${updateHotReload.error}\n请重启 DSH 后生效。点击「确定」关闭提示。`
                      : `新版本 v${updateNotice.version} 已安装，正在热加载（通常 5–15 秒）。\n稍后刷新页面即可；若超过 20 秒仍未更新，标题会提示热加载失败，请重启 DSH。点击「确定」关闭提示。`),
                h('div', { className: 'raf-modal-actions' },
                  h('button', { className: 'raf-btn raf-btn-primary', type: 'button', onClick: confirmUpdateNotice }, '确定')),
              ),
            )
          : null,
        !updateNotice && updateDialog
          ? h(
              'div',
              { className: 'raf-modal' },
              h(
                'div',
                { className: 'raf-modal-box' },
                h('div', { className: 'raf-modal-title' }, updateDialog.title),
                h('div', { className: 'raf-modal-text' }, updateDialog.text),
                h('div', { className: 'raf-modal-actions' },
                  h('button', { className: 'raf-btn raf-btn-primary', type: 'button', onClick: () => setUpdateDialog(null) }, '确定')),
              ),
            )
          : null,
        h(
          'div',
          {
            className: 'raf-bar',
            onPointerDown: event => {
              if (event.target.closest('button')) return
              event.preventDefault()
              setDrag({ mode: 'move', pointerX: event.clientX, pointerY: event.clientY, startX: pos.x, startY: pos.y })
            },
          },
          h('span', { className: 'raf-title', title: pluginVersion ? `robot-arm 插件 v${pluginVersion}${updateVersion ? (updateHotReload.error ? `，v${updateVersion} 热加载失败，需要重启 DSH：${updateHotReload.error}` : updateHotReload.available ? `，正在热加载 v${updateVersion}（通常 5–15 秒）` : `，已下载 v${updateVersion}，重启 DSH 生效`) : ''}` : 'robot-arm 插件' },
            pluginVersion ? `📷 摄像头 v${pluginVersion}${updateVersion ? (updateHotReload.error ? ` · v${updateVersion} 热加载失败` : updateHotReload.available ? ` · 正在热加载 v${updateVersion}…` : ` · 已下载 v${updateVersion}（重启生效）`) : ''}` : '📷 摄像头'),
          h(
            'select',
            {
              className: 'raf-dev-select',
              value: device,
              onPointerDown: event => event.stopPropagation(),
              onChange: event => {
                setFloat({ device: event.target.value })
                setFrameKey(Date.now())
              },
            },
            devices.length === 0 ? h('option', { value: '' }, '请先扫描设备') : null,
            device && !devices.some(item => item.id === device) ? h('option', { value: device }, device) : null,
            devices.map(item => h('option', { key: item.id, value: item.id }, item.ip || item.name)),
          ),
          h(
            'button',
            {
              className: 'raf-scan',
              type: 'button',
              disabled: scanBusy,
              onPointerDown: event => event.stopPropagation(),
              onClick: scan,
            },
            scanBusy ? '扫描中…' : '扫描',
          ),
          h(
            'button',
            {
              className: 'raf-scan',
              type: 'button',
              title: '串口配置：通过 USB 修改机械臂 WiFi',
              onPointerDown: event => event.stopPropagation(),
              onClick: openSerialPanel,
            },
            '串口',
          ),
          pluginMode === 'prod'
            ? h('button', {
                className: 'raf-update-btn',
                type: 'button',
                title: '手动检查并升级客户端',
                disabled: updateBusy,
                onPointerDown: event => event.stopPropagation(),
                onClick: manualUpdate,
              }, updateBusy ? '…' : '升级')
            : null,
          h('button', {
            className: 'raf-close',
            type: 'button',
            onPointerDown: event => event.stopPropagation(),
            onClick: () => setFloat({ open: false }),
          }, '✕'),
        ),
        serialOpen
          ? h(
              'div',
              { className: 'raf-serial-inline' },
              h(
                'select',
                {
                  value: serialPort,
                  onPointerDown: event => event.stopPropagation(),
                  onChange: event => setSerialPort(event.target.value),
                },
                serialPorts.length === 0
                  ? h('option', { value: '' }, '没有串口')
                  : serialPorts.map(item => h('option', { key: item.path, value: item.path }, `${item.path}${item.manufacturer ? ` · ${item.manufacturer}` : ''}`)),
              ),
              h('input', { type: 'text', value: wifiSsid, placeholder: 'WiFi 名称', onChange: event => setWifiSsid(event.target.value) }),
              h('input', { type: 'password', value: wifiPassword, placeholder: 'WiFi 密码', onChange: event => setWifiPassword(event.target.value) }),
              h('button', { className: 'raf-btn raf-btn-primary', type: 'button', disabled: serialBusy, onClick: writeWifi }, serialBusy ? '写入中…' : '确定'),
              driverInfo && driverInfo.missing && driverInfo.missing.length
                ? h('button', { className: 'raf-btn', type: 'button', disabled: driverBusy, onClick: fixDriver }, '装驱动')
                : null,
              h('button', { className: 'raf-btn', type: 'button', title: '收起', onClick: () => setSerialOpen(false) }, '✕'),
            )
          : null,
        draftPanelOpen
          ? h(
              'div',
              { className: 'raf-draft-panel' },
              h(
                'div',
                { className: 'raf-draft-panel-head' },
                h('b', null, '草稿管理'),
                h('span', { className: 'raf-serial-hint' }, `${drafts.length} 个`),
                h('button', { className: 'raf-btn', type: 'button', style: { marginLeft: 'auto' }, onClick: () => setDraftPanelOpen(false) }, '关闭'),
              ),
              h(
                'div',
                { className: 'raf-draft-list' },
                drafts.length === 0
                  ? h('div', { className: 'raf-serial-hint' }, '还没有草稿，点下面新建')
                  : drafts.map(draft =>
                      h(
                        'div',
                        {
                          key: draft.id,
                          className: 'raf-draft-row' + (draft.id === draftId ? ' on' : ''),
                          onClick: () => selectDraft(draft.id),
                        },
                        h(
                          'div',
                          { className: 'raf-draft-main' },
                          h('b', null, draft.name),
                          h('span', null, `${draft.count} 张 · ${new Date(draft.updatedAt).toLocaleString()}`),
                        ),
                        h('button', { className: 'raf-draft-btn', type: 'button', onClick: event => { event.stopPropagation(); renameDraft(draft) } }, '改名'),
                        h('button', { className: 'raf-draft-btn', type: 'button', onClick: event => { event.stopPropagation(); duplicateDraft(draft) } }, '复制'),
                        h('button', { className: 'raf-draft-btn', type: 'button', onClick: event => { event.stopPropagation(); deleteDraft(draft) } }, '删除'),
                      ),
                    ),
              ),
              h('button', { className: 'raf-btn', type: 'button', onClick: createDraft }, '＋ 新建草稿'),
            )
          : null,
        h(
          'div',
          { className: 'raf-body' + (railBottom ? ' stacked' : '') },
          h(
            'div',
            { className: 'raf-stage-card' },
            h(
              'div',
              { className: 'raf-stage', ref: stageRef },
          device
            ? h('canvas', {
                ref: canvasRef,
                onPointerDown: onDown,
                onPointerMove: event => {
                  onMove(event)
                  const point = pointFromEvent(event)
                  if (point) setHoverPoint(point)
                },
                onPointerUp: onUp,
                onDoubleClick: async event => {
                  if (sync) return
                  const point = pointFromEvent(event)
                  if (!point) return
                  const hit = shapeAt(point)
                  if (hit < 0) return
                  const shape = shapes[hit]
                  const label = await askText('这段框选表示什么？（留空清除）', shape.label || '')
                  if (label === null) return
                  setUndo(stack => [...stack, shapes])
                  const next = shapes.map((item, index) => index === hit ? { ...item, label: label.trim() || undefined } : item)
                  setShapes(next)
                  setSelectedShape(hit)
                  autoSaveCard(next)
                },
                onPointerLeave: () => {
                  setDraft(null)
                  setPressDot(null)
                  setHoverPoint(null)
                },
              })
            : h('div', { className: 'raf-empty' },
                float.opening ? '正在选择设备…' : '请先扫描并选择机械臂'),
          device && !image && !loading
            ? h('div', { className: 'raf-overlay' }, '点「拍照」获取画面')
            : null,
          hoverPoint
            ? h('div', { className: 'raf-pos' }, `x ${(hoverPoint.x * 100).toFixed(1)}% · y ${(hoverPoint.y * 100).toFixed(1)}%`)
            : null,
          pressDot ? h('span', { className: 'raf-dot', style: { left: pressDot.left, top: pressDot.top } }) : null,
          ripples.map(ripple => h('span', { key: ripple.id, className: 'raf-ripple', style: { left: ripple.left, top: ripple.top } })),
          loading && !image ? h('div', { className: 'raf-overlay' }, '正在取图…') : null,
          loading && image ? h('div', { className: 'raf-refresh' }, '刷新中…') : null,
          failed ? h('div', { className: 'raf-overlay' }, frameError ? `取图失败：${frameError}` : '取图失败（设备离线或相机未开）') : null,
            ),
          ),
          h(
            'div',
            { className: 'raf-rail' + (railBottom ? ' bottom' : '') },
            h(
              'div',
              { className: 'raf-rail-head' },
              h(
                'select',
                {
                  className: 'raf-draft-select',
                  value: draftId,
                  onPointerDown: event => event.stopPropagation(),
                  onChange: event => selectDraft(event.target.value),
                },
                drafts.length === 0
                  ? h('option', { value: '' }, '草稿')
                  : drafts.map(item => h('option', { key: item.id, value: item.id }, `${item.name} (${item.count})`)),
              ),
              h('button', { className: 'raf-draft-btn', type: 'button', title: '新建草稿', onPointerDown: event => event.stopPropagation(), onClick: createDraft }, '＋'),
              h('button', { className: 'raf-draft-btn', type: 'button', title: '管理草稿', onPointerDown: event => event.stopPropagation(), onClick: () => setDraftPanelOpen(true) }, '⋯'),
            ),
            draftCards.length === 0
              ? h('div', { className: 'raf-thumb-empty' }, '点「＋ 草稿」\n保存当前画面')
              : draftCards.map(card =>
                  h(
                    'div',
                    {
                      key: card.id,
                      className: 'raf-thumb' + (editingCard === card.id ? ' sel' : '') + (dragCard === card.id ? ' dragging' : '') + (dropIndex === card.index && dragCard && dragCard !== card.id ? ' drop' : ''),
                      title: [card.caption, card.remark].filter(Boolean).join(' · ') || `草稿 #${card.index + 1}（双击写说明）`,
                      onPointerDown: event => {
                        if (event.button !== 0 || event.target.closest('button')) return
                        event.stopPropagation()
                        thumbDragRef.current = { id: card.id, startX: event.clientX, startY: event.clientY, active: false }
                        event.currentTarget.setPointerCapture?.(event.pointerId)
                      },
                      onPointerMove: event => {
                        const drag = thumbDragRef.current
                        if (!drag || drag.id !== card.id) return
                        if (!drag.active && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 5) {
                          drag.active = true
                          setDragCard(card.id)
                        }
                        if (!drag.active) return
                        const node = document.elementFromPoint(event.clientX, event.clientY)?.closest?.('.raf-thumb')
                        const targetId = node?.getAttribute('data-card-id') ?? ''
                        const target = draftCards.findIndex(item => item.id === targetId)
                        setDropIndex(target >= 0 ? target : null)
                      },
                      onPointerUp: event => {
                        const drag = thumbDragRef.current
                        thumbDragRef.current = null
                        if (!drag) return
                        const moved = drag.active
                        const target = dropIndex
                        setDragCard('')
                        setDropIndex(null)
                        if (moved) {
                          if (target !== null) reorderDraft(drag.id, target)
                        } else {
                          selectDraftCard(card)
                        }
                      },
                      onPointerCancel: () => {
                        thumbDragRef.current = null
                        setDragCard('')
                        setDropIndex(null)
                      },
                      onDoubleClick: async event => {
                        event.stopPropagation()
                        const caption = await askText('这张图的说明（可留空）', card.caption || '')
                        if (caption === null) return
                        try {
                          const response = await fetch('/robot-arm/draft/update', {
                            method: 'POST',
                            credentials: 'same-origin',
                            headers: { 'content-type': 'application/json' },
                            body: JSON.stringify({ device, draft: draftId, card: card.id, caption }),
                          })
                          const body = await response.json().catch(() => ({}))
                          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
                          await loadDraft(draftId)
                        } catch (error) {
                          setNotice(`说明保存失败：${String(error?.message ?? error)}`)
                        }
                      },
                      onDragStart: event => event.preventDefault(),
                      'data-card-id': card.id,
                    },
                    h('img', { src: draftImageUrl(card), alt: '', draggable: false }),
                    h('span', { className: 'idx' }, String(card.index + 1)),
                    h('button', {
                      className: 'del',
                      type: 'button',
                      onPointerDown: event => event.stopPropagation(),
                      onClick: event => {
                        event.stopPropagation()
                        deleteDraftCard(card)
                      },
                    }, '×'),
                    Array.isArray(card.annotations) && card.annotations.length ? h('span', { className: 'dot' }) : null,
                  ),
                ),
          ),
        ),
        h(
          'div',
          { className: 'raf-tools' },
          h(
            'div',
            { className: 'raf-tool-group' },
            h('button', { className: 'raf-btn raf-btn-wide', type: 'button', onClick: capture, disabled: busyMode !== null },
              busyMode !== null
                ? [h('span', { key: 's', className: 'raf-spinner' }), busyMode === 'capture' ? '拍照中…' : '拍照']
                : '拍照'),
            h('button', { className: 'raf-btn raf-btn-wide', type: 'button', onClick: runOcr, disabled: busyMode !== null },
              busyMode !== null
                ? [h('span', { key: 's', className: 'raf-spinner' }), busyMode === 'ocr' ? '识字中…' : '识字']
                : '识字'),
          ),
          h(
            'div',
            { className: 'raf-tool-group' },
            h('button', { className: 'raf-btn' + (tool === 'rect' ? ' on' : ''), type: 'button', onClick: () => setTool('rect') }, '框选'),
            h('button', { className: 'raf-btn', type: 'button', onClick: () => setRot(value => (value ? 0 : 90)) }, rot ? '竖屏' : '横屏'),
            h(
              'label',
              { className: 'raf-sync', title: '单击=真机点击，拖动=真机滑屏，可连续操作；停手约 2.5 秒后自动刷新画面' },
              h('input', { type: 'checkbox', checked: sync, onChange: event => setSync(event.target.checked) }),
              '远程控制',
            ),
          ),
          h(
            'div',
            { className: 'raf-tool-group raf-tool-group-draft' },
            h('button', {
              className: 'raf-btn raf-btn-wide raf-btn-primary raf-btn-draft',
              type: 'button',
              disabled: draftBusy || !image,
              title: '把当前画面和标注加入草稿（已打开的卡片改动会自动保存）',
              onClick: appendDraft,
            }, draftBusy ? '保存中…' : '＋ 草稿'),
          ),
        ),
        h('div', {
          className: 'raf-resize',
          onPointerDown: event => {
            event.preventDefault()
            event.stopPropagation()
            setDrag({ mode: 'resize', pointerX: event.clientX, pointerY: event.clientY, w: size.w, h: size.h })
          },
        }),
      )
    }

    function RobotPanel(props) {
      const t = typeof props.t === 'function' ? props.t : key => key
      const { askText, askConfirm, node: promptDialog } = usePromptDialogs()
      const onBack = typeof props.onBack === 'function' ? props.onBack : undefined
      const [deviceId, setDeviceId] = React.useState(undefined)
      const [actionBusy, setActionBusy] = React.useState('')
      const [notice, setNotice] = React.useState('')
      const [frameKey, setFrameKey] = React.useState(Date.now())
      const [frameFailed, setFrameFailed] = React.useState(false)
      const [frameLoading, setFrameLoading] = React.useState(true)
      const [refreshKey, setRefreshKey] = React.useState(0)
      const { state, error } = useArmState(deviceId, refreshKey)
      const [scanBusy, setScanBusy] = React.useState(false)
      const [scanNotice, setScanNotice] = React.useState('')
      const [scanDevices, setScanDevices] = React.useState([])
      const [ocrBusy, setOcrBusy] = React.useState(false)
      const [ocrResult, setOcrResult] = React.useState(null)
      const [matchBusy, setMatchBusy] = React.useState(false)
      const [matchResult, setMatchResult] = React.useState(null)
      const [templateUrl, setTemplateUrl] = React.useState('')
      const [threshold, setThreshold] = React.useState('0.85')
      const [boardBusy, setBoardBusy] = React.useState(false)
      const [boardDetail, setBoardDetail] = React.useState(null)
      const [regionText, setRegionText] = React.useState('')
      const [regionEditor, setRegionEditor] = React.useState(null)
      const [rotation, setRotation] = React.useState(0)
      const [zoom, setZoom] = React.useState(1)
      const [pan, setPan] = React.useState({ x: 0, y: 0 })
      const [selection, setSelection] = React.useState(null)
      const [selectMode, setSelectMode] = React.useState(false)
      const [sync, setSync] = React.useState(false)
      const [hover, setHover] = React.useState(null)
      const [drag, setDrag] = React.useState(null)
      const [resize, setResize] = React.useState(null)
      const canvasRef = React.useRef(null)
      const stageRef = React.useRef(null)

      const devices = scanDevices
      const activeId = deviceId || ''
      const online = Boolean(activeId && state && state.state && !state.offline)
      const boards = state && Array.isArray(state.boards) ? state.boards : []
      React.useEffect(() => { setFloat({ device: activeId }) }, [activeId])
      const clamp01 = value => Math.min(1, Math.max(0, value))

      const runAction = async action => {
        if (action === 'home' && !(await askConfirm(t('confirmHome')))) return
        setActionBusy(action)
        setNotice('')
        try {
          const response = await fetch(ACTION_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ device: activeId, action, preMove: true }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setNotice(action === 'capture' ? t('confirmCaptured') : t('running'))
          setFrameFailed(false)
          setFrameKey(Date.now())
        } catch (caught) {
          setNotice(String(caught && caught.message ? caught.message : caught))
        } finally {
          setActionBusy('')
        }
      }

      const runScan = async () => {
        setScanBusy(true)
        setScanNotice('')
        try {
          const response = await fetch(SCAN_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({}),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          const list = Array.isArray(body.devices) ? body.devices : []
          setScanDevices(list)
          setScanNotice(list.length ? `${t('scanFound')}: ${list.map(item => item.ip).join(', ')}` : t('scanNone'))
          if (list.length && !deviceId) setDeviceId(list[0].id)
          setRefreshKey(key => key + 1)
        } catch (caught) {
          setScanNotice(String(caught && caught.message ? caught.message : caught))
        } finally {
          setScanBusy(false)
        }
      }

      const pointFromEvent = event => {
        const canvas = canvasRef.current
        if (!canvas) return null
        const rect = canvas.getBoundingClientRect()
        if (rect.width <= 0 || rect.height <= 0) return null
        return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height }
      }

      const toDevicePoint = point =>
        rotation === 90 ? { x: clamp01(1 - point.y), y: clamp01(point.x) } : { x: clamp01(point.x), y: clamp01(point.y) }

      const runClick = async point => {
        if (!online) return
        const devicePoint = toDevicePoint(point)
        setActionBusy('click')
        setNotice('')
        try {
          const response = await fetch(ACTION_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ device: activeId, action: 'click', x: devicePoint.x, y: devicePoint.y }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setNotice(`✓ 点击 ${(devicePoint.x * 100).toFixed(1)}%, ${(devicePoint.y * 100).toFixed(1)}%`)
        } catch (caught) {
          setNotice(String(caught && caught.message ? caught.message : caught))
        } finally {
          setActionBusy('')
        }
      }

      const cropSelection = () => {
        const canvas = canvasRef.current
        if (!canvas || !selection) return ''
        const x1 = Math.min(clamp01(selection.x1), clamp01(selection.x2))
        const y1 = Math.min(clamp01(selection.y1), clamp01(selection.y2))
        const x2 = Math.max(clamp01(selection.x1), clamp01(selection.x2))
        const y2 = Math.max(clamp01(selection.y1), clamp01(selection.y2))
        const sx = Math.round(x1 * canvas.width)
        const sy = Math.round(y1 * canvas.height)
        const sw = Math.round((x2 - x1) * canvas.width)
        const sh = Math.round((y2 - y1) * canvas.height)
        if (sw < 4 || sh < 4) return ''
        const crop = document.createElement('canvas')
        crop.width = sw
        crop.height = sh
        crop.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh)
        return crop.toDataURL('image/jpeg', 0.92)
      }

      const runOcr = async () => {
        setOcrBusy(true)
        setOcrResult(null)
        try {
          const payload = { device: activeId, preMove: true }
          const crop = cropSelection()
          if (crop) payload.image = crop
          const response = await fetch(OCR_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setOcrResult(body)
        } catch (caught) {
          setOcrResult({ error: String(caught && caught.message ? caught.message : caught) })
        } finally {
          setOcrBusy(false)
        }
      }

      const onTemplateFile = event => {
        const file = event.target.files && event.target.files[0]
        if (!file) return
        const reader = new FileReader()
        reader.onload = () => {
          setTemplateUrl(String(reader.result || ''))
          setMatchResult(null)
        }
        reader.readAsDataURL(file)
      }

      const runMatch = async () => {
        if (!templateUrl) return
        setMatchBusy(true)
        setMatchResult(null)
        try {
          const response = await fetch(MATCH_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ device: activeId, template: templateUrl, threshold: Number(threshold) || 0.85, preMove: true }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setMatchResult(body)
        } catch (caught) {
          setMatchResult({ error: String(caught && caught.message ? caught.message : caught) })
        } finally {
          setMatchBusy(false)
        }
      }

      const loadBoard = async name => {
        setBoardBusy(true)
        setBoardDetail(null)
        try {
          const query = `?device=${encodeURIComponent(activeId)}&name=${encodeURIComponent(name)}`
          const response = await fetch(BOARD_ENDPOINT + query, { credentials: 'same-origin' })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setBoardDetail(body)
        } catch (caught) {
          setBoardDetail({ error: String(caught && caught.message ? caught.message : caught) })
        } finally {
          setBoardBusy(false)
        }
      }

      // load frame into canvas (rotation baked into pixels; coordinates then stay simple)
      React.useEffect(() => {
        let cancelled = false
        setSelection(null)
        if (!online) {
          setFrameLoading(false)
          setFrameFailed(false)
          return undefined
        }
        setFrameLoading(true)
        setFrameFailed(false)
        const image = new window.Image()
        image.onload = () => {
          if (cancelled) return
          const canvas = canvasRef.current
          if (!canvas) return
          const w = image.naturalWidth || image.width
          const h = image.naturalHeight || image.height
          const rotated = rotation === 90 || rotation === 270
          canvas.width = rotated ? h : w
          canvas.height = rotated ? w : h
          const ctx = canvas.getContext('2d')
          ctx.clearRect(0, 0, canvas.width, canvas.height)
          if (rotation === 90) {
            ctx.translate(0, canvas.height)
            ctx.rotate(-Math.PI / 2)
          } else if (rotation === 180) {
            ctx.translate(canvas.width, canvas.height)
            ctx.rotate(Math.PI)
          } else if (rotation === 270) {
            ctx.translate(canvas.width, 0)
            ctx.rotate(Math.PI / 2)
          }
          ctx.drawImage(image, 0, 0)
          setFrameLoading(false)
        }
        image.onerror = () => {
          if (!cancelled) {
            setFrameFailed(true)
            setFrameLoading(false)
          }
        }
        image.src = `${IMAGE_ENDPOINT}?device=${encodeURIComponent(activeId)}&t=${frameKey}`
        return () => {
          cancelled = true
        }
      }, [activeId, frameKey, rotation, online])

      React.useEffect(() => {
        setZoom(1)
        setPan({ x: 0, y: 0 })
      }, [activeId, frameKey])

      React.useEffect(() => {
        const stage = stageRef.current
        if (!stage) return undefined
        const onWheel = event => {
          event.preventDefault()
          const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12
          setZoom(value => Math.min(6, Math.max(0.3, value * factor)))
        }
        stage.addEventListener('wheel', onWheel, { passive: false })
        return () => stage.removeEventListener('wheel', onWheel)
      }, [frameLoading])

      const onPointerDown = event => {
        const point = pointFromEvent(event)
        if (!point) return
        event.currentTarget.setPointerCapture?.(event.pointerId)
        const mode = selectMode ? 'select' : 'pan'
        setDrag({ mode, startClientX: event.clientX, startClientY: event.clientY, startX: point.x, startY: point.y, panStart: pan })
        if (mode === 'select') { setSelection({ x1: point.x, y1: point.y, x2: point.x, y2: point.y }); setRegionText('') }
      }

      const onPointerMove = event => {
        const point = pointFromEvent(event)
        if (!point) return
        setHover(point)
        if (!drag) return
        if (drag.mode === 'select') {
          setSelection({ x1: clamp01(drag.startX), y1: clamp01(drag.startY), x2: clamp01(point.x), y2: clamp01(point.y) })
        } else {
          setPan({ x: drag.panStart.x + (event.clientX - drag.startClientX), y: drag.panStart.y + (event.clientY - drag.startClientY) })
        }
      }

      const onPointerUp = event => {
        if (drag) {
          const moved = Math.hypot(event.clientX - drag.startClientX, event.clientY - drag.startClientY) > 3
          if (drag.mode === 'select' && moved) setSelectMode(false)
          if (!moved && !selectMode && sync) {
            const point = pointFromEvent(event)
            if (point && point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1) runClick(point)
          }
          setDrag(null)
        }
      }

      const onPointerLeave = () => {
        setHover(null)
        setDrag(null)
      }

      const startResize = event => {
        event.stopPropagation()
        event.currentTarget.setPointerCapture?.(event.pointerId)
        setResize({ startX: event.clientX, startY: event.clientY, startZoom: zoom })
      }

      const moveResize = event => {
        if (!resize) return
        event.stopPropagation()
        const delta = ((event.clientX - resize.startX) + (event.clientY - resize.startY)) / 2
        setZoom(Math.min(6, Math.max(0.3, resize.startZoom * (1 + delta / 200))))
      }

      const endResize = event => {
        event.stopPropagation()
        setResize(null)
      }

      const bumpZoom = factor => {
        setZoom(value => Math.min(6, Math.max(0.3, value * factor)))
      }

      const openRegionEditor = event => {
        if (!selection) return
        const point = pointFromEvent(event)
        if (!point) return
        const x1 = Math.min(selection.x1, selection.x2)
        const y1 = Math.min(selection.y1, selection.y2)
        const x2 = Math.max(selection.x1, selection.x2)
        const y2 = Math.max(selection.y1, selection.y2)
        if (point.x < x1 || point.x > x2 || point.y < y1 || point.y > y2) return
        setRegionEditor({
          text: regionText,
          board: boards.length > 0 ? boards[0].name : '__new__',
          newBoard: boards.length > 0 ? '' : 'screen_notes',
        })
      }

      const saveRegion = async () => {
        if (!regionEditor || !selection) return
        const target = regionEditor.board === '__new__' ? String(regionEditor.newBoard || '').trim() : regionEditor.board
        if (!target) {
          setNotice('请填写事件板名')
          return
        }
        const canvas = canvasRef.current
        const rect = {
          x1: Math.min(selection.x1, selection.x2),
          y1: Math.min(selection.y1, selection.y2),
          x2: Math.max(selection.x1, selection.x2),
          y2: Math.max(selection.y1, selection.y2),
        }
        setActionBusy('region')
        setNotice('')
        try {
          const response = await fetch(BOARD_APPEND_ENDPOINT, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              device: activeId,
              board: target,
              create: regionEditor.board === '__new__',
              text: regionEditor.text,
              rect,
              width: canvas?.width || 0,
              height: canvas?.height || 0,
            }),
          })
          const body = await response.json().catch(() => ({}))
          if (!response.ok || body.ok === false) throw new Error(body.error || `HTTP ${response.status}`)
          setRegionText(regionEditor.text)
          setRegionEditor(null)
          setNotice(`✓ 已载入事件板 ${target}（步骤 ${body.step}）`)
          setRefreshKey(key => key + 1)
        } catch (caught) {
          setNotice(String(caught && caught.message ? caught.message : caught))
        } finally {
          setActionBusy('')
        }
      }

      const selectionBox = selection
        ? {
            left: `${Math.min(selection.x1, selection.x2) * 100}%`,
            top: `${Math.min(selection.y1, selection.y2) * 100}%`,
            width: `${Math.abs(selection.x2 - selection.x1) * 100}%`,
            height: `${Math.abs(selection.y2 - selection.y1) * 100}%`,
          }
        : null

      return h(
        'div',
        { className: 'ra-page' },
        h('style', null, css),
        promptDialog,
        h(
          'div',
          { className: 'ra-inner' },
          h(
            'header',
            { className: 'ra-head' },
            h('div', null, h('h1', { className: 'ra-title' }, t('title')), h('p', { className: 'ra-sub' }, t('subtitle'))),
            h(
              'div',
              { className: 'ra-row' },
              h(
                'button',
                {
                  className: 'ra-btn',
                  type: 'button',
                  onClick: () => {
                    if (!activeId) {
                      setNotice('请先扫描并选择设备')
                      return
                    }
                    setFloat({ open: true, device: activeId })
                  },
                },
                '⧉ 浮动窗口',
              ),
              onBack ? h('button', { className: 'ra-btn', type: 'button', onClick: onBack }, t('back')) : null,
            ),
          ),

          h(
            'section',
            { className: 'ra-card' },
            h(
              'div',
              { className: 'ra-row' },
              statusDot(online),
              h('span', { className: 'ra-badge' }, online ? t('online') : t('offline')),
              h(
                'select',
                {
                  className: 'ra-select',
                  value: activeId,
                  onChange: event => {
                    setDeviceId(event.target.value)
                    setFrameKey(Date.now())
                  },
                },
                h('option', { value: '' }, devices.length === 0 ? t('scanFirst') : t('device')),
                devices.map(device => h('option', { key: device.id, value: device.id }, `${device.name}${device.ip ? ` (${device.ip})` : ''}`)),
              ),
              h(
                'button',
                { className: 'ra-btn', type: 'button', onClick: runScan, disabled: scanBusy },
                scanBusy ? t('scanning') : t('scan'),
              ),
              scanNotice ? h('span', { className: 'ra-label' }, scanNotice) : null,
            ),
            activeId && (error || (state && state.error)) ? h('p', { className: 'ra-error' }, error || state.error) : null,
            h(
              'div',
              {
                className: 'ra-stage',
                ref: stageRef,
                onPointerDown,
                onPointerMove,
                onPointerUp,
                onPointerLeave,
                onDoubleClick: openRegionEditor,
                style: { cursor: selectMode ? 'crosshair' : drag ? 'grabbing' : sync ? 'pointer' : 'grab' },
              },
              h(
                'div',
                { className: 'ra-canvas-wrap', style: { transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` } },
                h('canvas', { className: 'ra-canvas', ref: canvasRef }),
                selectionBox
                  ? h(
                      'div',
                      { className: 'ra-sel', style: selectionBox },
                      h('div', { className: 'ra-sel-label' }, regionText || '双击编辑区域描述'),
                    )
                  : null,
              ),
              !online ? h('div', { className: 'ra-overlay' }, t('offline')) : null,
              online && frameLoading ? h('div', { className: 'ra-overlay' }, t('loading')) : null,
              online && frameFailed ? h('div', { className: 'ra-overlay' }, t('frameFail')) : null,
              hover
                ? h('div', { className: 'ra-pos' }, `x ${(hover.x * 100).toFixed(1)}% · y ${(hover.y * 100).toFixed(1)}%`)
                : null,
              h(
                'div',
                { className: 'ra-zoombar', onPointerDown: event => event.stopPropagation() },
                h('button', { className: 'ra-zoom-btn', type: 'button', onClick: () => bumpZoom(1 / 1.2), title: '缩小' }, '−'),
                h('span', { className: 'ra-zoom-label' }, `${Math.round(zoom * 100)}%`),
                h('button', { className: 'ra-zoom-btn', type: 'button', onClick: () => bumpZoom(1.2), title: '放大' }, '+'),
                h(
                  'button',
                  { className: 'ra-zoom-btn', type: 'button', onClick: () => { setZoom(1); setPan({ x: 0, y: 0 }); }, title: '适应窗口' },
                  '适应',
                ),
              ),
              h(
                'div',
                {
                  className: 'ra-resize-handle',
                  title: '拖动这里拉伸图片大小',
                  onPointerDown: startResize,
                  onPointerMove: moveResize,
                  onPointerUp: endResize,
                  onPointerCancel: endResize,
                },
                '⤡',
              ),
            ),
            h(
              'div',
              { className: 'ra-toolbar' },
              h('button', { className: 'ra-btn', type: 'button', onClick: () => setRotation(value => (value === 90 ? 0 : 90)), disabled: !online }, rotation === 90 ? t('portrait') : t('landscape')),
              h(
                'button',
                {
                  className: 'ra-btn' + (selectMode ? ' ra-btn-active' : ''),
                  type: 'button',
                  onClick: () => {
                    setSelectMode(value => !value)
                    if (!selectMode) setSelection(null)
                  },
                  disabled: !online,
                },
                t('region'),
              ),
              h('button', { className: 'ra-btn', type: 'button', onClick: runOcr, disabled: !online || ocrBusy }, ocrBusy ? t('ocrRunning') : t('recognize')),
              h('button', { className: 'ra-btn', type: 'button', onClick: () => runAction('capture'), disabled: actionBusy !== '' || !online }, t('photo')),
              h('span', { style: { flex: 1 } }),
              h(
                'label',
                { className: 'ra-sync' },
                h('input', { type: 'checkbox', checked: sync, onChange: event => setSync(event.target.checked) }),
                t('sync'),
              ),
            ),
            notice ? h('p', { className: 'ra-label' }, notice) : null,
            regionEditor
              ? h(
                  'div',
                  { className: 'ra-region-editor' },
                  h('div', { className: 'ra-row' }, h('strong', null, '区域描述'), h('span', { className: 'ra-tag' }, '双击区域 Box 可再次编辑')),
                  h('textarea', {
                    className: 'ra-textarea',
                    rows: 3,
                    value: regionEditor.text,
                    placeholder: '描述这个区域里的问题，例如：按钮被挡住 / 这里是登录入口 / 点击无效…',
                    onChange: event => setRegionEditor({ ...regionEditor, text: event.target.value }),
                  }),
                  h(
                    'div',
                    { className: 'ra-row' },
                    boards.length > 0
                      ? h(
                          'select',
                          {
                            className: 'ra-select',
                            value: regionEditor.board,
                            onChange: event => setRegionEditor({ ...regionEditor, board: event.target.value }),
                          },
                          boards.map(board => h('option', { key: board.name, value: board.name }, `${board.title || board.name} (${board.name})`)),
                          h('option', { value: '__new__' }, '＋ 新建事件板'),
                        )
                      : null,
                    regionEditor.board === '__new__'
                      ? h('input', {
                          className: 'ra-input-wide',
                          placeholder: '新事件板名（2~16 位）',
                          value: regionEditor.newBoard,
                          onChange: event => setRegionEditor({ ...regionEditor, newBoard: event.target.value }),
                        })
                      : null,
                    h('button', { className: 'ra-btn', type: 'button', onClick: saveRegion, disabled: actionBusy !== '' }, '载入事件'),
                    h('button', { className: 'ra-btn', type: 'button', onClick: () => setRegionEditor(null) }, '取消'),
                  ),
                )
              : null,
          ),

          h(
            'section',
            { className: 'ra-card' },
            h('div', { className: 'ra-row' }, h('strong', null, t('vision')), ocrResult && Array.isArray(ocrResult.items) ? h('span', { className: 'ra-badge' }, `${ocrResult.items.length} items`) : null),
            ocrResult
              ? ocrResult.error
                ? h('p', { className: 'ra-error' }, ocrResult.error)
                : h('pre', { className: 'ra-pre' }, ocrResult.text || t('ocrEmpty'))
              : h('p', { className: 'ra-empty' }, t('ocrEmpty')),
            h(
              'div',
              { className: 'ra-row', style: { marginTop: 14 } },
              h('span', { className: 'ra-label' }, t('findImage')),
              h('input', { type: 'file', accept: 'image/*', onChange: onTemplateFile }),
              templateUrl ? h('img', { className: 'ra-thumb', src: templateUrl, alt: t('template') }) : null,
              h('span', { className: 'ra-label' }, t('threshold')),
              h('input', {
                className: 'ra-input',
                type: 'number',
                min: '0.1',
                max: '1',
                step: '0.01',
                value: threshold,
                onChange: event => setThreshold(event.target.value),
              }),
              h('button', { className: 'ra-btn', type: 'button', onClick: runMatch, disabled: !online || matchBusy || !templateUrl }, matchBusy ? t('running') : t('findImage')),
            ),
            matchResult
              ? matchResult.error
                ? h('p', { className: 'ra-error' }, matchResult.error)
                : h(
                    'pre',
                    { className: 'ra-pre' },
                    `${matchResult.found ? t('matchFound') : t('matchMiss')} · confidence ${matchResult.confidence}`
                      + (matchResult.found ? ` · x ${matchResult.x} · y ${matchResult.y}` : '')
                      + ` · ${matchResult.ms ?? '?'} ms`,
                  )
              : null,
          ),

          h(
            'section',
            { className: 'ra-card' },
            h('div', { className: 'ra-row' }, h('strong', null, t('boards'))),
            boards.length === 0
              ? h('p', { className: 'ra-empty' }, t('boardsEmpty'))
              : h(
                  'div',
                  { className: 'ra-list' },
                  boards.map(board =>
                    h(
                      'div',
                      { key: board.name, className: 'ra-item ra-board', onClick: () => loadBoard(board.name) },
                      h(
                        'div',
                        null,
                        h('div', { className: 'ra-item-title' }, board.title || board.name),
                        h('div', { className: 'ra-item-sub' }, `${board.name}${board.project ? ` · ${board.project}` : ''}`),
                      ),
                      h('span', { className: 'ra-badge' }, `${board.steps} ${t('steps')}`),
                    ),
                  ),
                ),
            boardBusy
              ? h('p', { className: 'ra-empty' }, t('boardLoading'))
              : boardDetail
                ? boardDetail.error
                  ? h('p', { className: 'ra-error' }, boardDetail.error)
                  : h('pre', { className: 'ra-pre' }, boardDetail.text)
                : null,
          ),
        ),
      )
    }

    function RobotIcon(props) {
      const size = typeof props.size === 'number' && props.size > 0 ? props.size : 20
      const active = props.active === true
      const t = typeof props.t === 'function' ? props.t : key => key
      const [online, setOnline] = React.useState(false)
      React.useEffect(() => {
        let disposed = false
        let timer = null
        const load = async () => {
          try {
            const response = await fetch(STATE_ENDPOINT, { credentials: 'same-origin' })
            const body = await response.json()
            if (!disposed) setOnline(Boolean(body && body.state && !body.offline))
          } catch {
            if (!disposed) setOnline(false)
          } finally {
            if (!disposed) timer = setTimeout(load, POLL_MS * 2)
          }
        }
        load()
        return () => {
          disposed = true
          if (timer !== null) clearTimeout(timer)
        }
      }, [])
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          role: 'img',
          'aria-label': t('panel'),
          style: { opacity: active ? 1 : 0.8 },
        },
        h('path', { d: 'M4 21h7' }),
        h('path', { d: 'M7.5 21v-3.2' }),
        h('circle', { cx: 7.5, cy: 16.4, r: 1.6 }),
        h('path', { d: 'M8.7 15.2 13.4 9.6' }),
        h('circle', { cx: 14.1, cy: 8.7, r: 1.7 }),
        h('path', { d: 'M15.5 8.1 19.4 9.9' }),
        h('path', { d: 'm19 9.4 1.6 1.6-2.6 2.6-1.6-1.6z' }),
        h('circle', {
          cx: 20.3,
          cy: 4.6,
          r: 2.2,
          style: { fill: online ? 'var(--dsw-alias-state-success-primary)' : 'var(--dsw-alias-state-idle-primary)', stroke: 'none' },
        }),
      )
    }

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, dicts), 'robot-arm: dictionaries')
      const t = ctx.locale.bind(NS)
      const layout = ctx.get('layout')
      const onBack = () => {
        try {
          layout?.selectPanel(null)
        } catch {
          // Missing layout only loses this shortcut.
        }
      }
      ctx.slots.inject('shell.overlay', () =>
        ctx.slots.register({ name: 'shell.overlay', id: PANEL_ID + '-float', order: 200, locale: NS, inject: () => ({ t }) }, FloatingCamera),
      )
      ctx.slots.inject('conversation.input.left', () =>
        ctx.slots.register({ name: 'conversation.input.left', id: PANEL_ID + '-camera', order: 41 }, CameraChip),
      )
    }

    return { inject: ['slots', 'locale'], apply }
  },
})
