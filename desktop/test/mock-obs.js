'use strict';
// Tiny stand-in for obs-websocket v5, enough to exercise the OBS remote without
// running OBS. Usage: node test/mock-obs.js [port] [password]

const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const b64 = (s) => crypto.createHash('sha256').update(s).digest('base64');

function createMockObs({ port = 4475, password = 'test123' } = {}) {
  const state = {
    scenes: ['Starting Soon', 'Gameplay', 'Just Chatting', 'BRB', 'Ending'], // UI order (top first)
    program: 'Starting Soon',
    preview: 'Gameplay',
    studio: false,
    stream: false,
    streamStart: 0,
    record: false,
    recordPaused: false,
    recordStart: 0,
    replay: false,
    vcam: false,
    inputs: {
      'Mic/Aux': { kind: 'wasapi_input_capture', muted: false, vol: 1 },
      'Desktop Audio': { kind: 'wasapi_output_capture', muted: false, vol: 0.5 },
      'Now Playing': { kind: 'text_gdiplus_v3' },
      Webcam: { kind: 'dshow_input' },
      'Game Capture': { kind: 'game_capture' },
    },
    items: {}, // scene -> [{id, source, enabled}] (top first)
    log: [],
  };
  let nextId = 1;
  for (const sc of state.scenes) {
    state.items[sc] = [
      { id: nextId++, source: 'Now Playing', enabled: true },
      { id: nextId++, source: 'Webcam', enabled: true },
      { id: nextId++, source: 'Game Capture', enabled: sc === 'Gameplay' },
    ];
  }

  const wss = new WebSocketServer({ port, handleProtocols: () => 'obswebsocket.json' });
  const clients = new Set();

  const emit = (eventType, eventData, intent) => {
    for (const c of clients) {
      if (c.subs & intent) c.send(JSON.stringify({ op: 5, d: { eventType, eventIntent: intent, eventData } }));
    }
  };

  const outputStatus = (active, start) => ({
    outputActive: active,
    outputDuration: active ? Date.now() - start : 0,
  });

  function handle(type, data) {
    state.log.push(type);
    const need = (cond, msg) => { if (!cond) { const e = new Error(msg); e.code = 600; throw e; } };
    switch (type) {
      case 'GetVersion': return { obsVersion: 'mock', obsWebSocketVersion: '5.0.0', rpcVersion: 1 };
      case 'GetSceneList':
        return {
          currentProgramSceneName: state.program,
          currentPreviewSceneName: state.studio ? state.preview : null,
          scenes: state.scenes.map((n, i) => ({ sceneName: n, sceneIndex: state.scenes.length - 1 - i })).reverse(),
        };
      case 'SetCurrentProgramScene':
        need(state.scenes.includes(data.sceneName), 'No source was found');
        state.program = data.sceneName;
        emit('CurrentProgramSceneChanged', { sceneName: state.program }, 4);
        return {};
      case 'GetCurrentPreviewScene':
        need(state.studio, 'Studio mode is not active');
        return { currentPreviewSceneName: state.preview };
      case 'SetCurrentPreviewScene':
        need(state.studio, 'Studio mode is not active');
        state.preview = data.sceneName;
        emit('CurrentPreviewSceneChanged', { sceneName: state.preview }, 4);
        return {};
      case 'GetStudioModeEnabled': return { studioModeEnabled: state.studio };
      case 'SetStudioModeEnabled':
        state.studio = !!data.studioModeEnabled;
        emit('StudioModeStateChanged', { studioModeEnabled: state.studio }, 1024);
        return {};
      case 'TriggerStudioModeTransition': {
        need(state.studio, 'Studio mode is not active');
        const old = state.program;
        state.program = state.preview;
        state.preview = old;
        emit('CurrentProgramSceneChanged', { sceneName: state.program }, 4);
        emit('CurrentPreviewSceneChanged', { sceneName: state.preview }, 4);
        return {};
      }
      case 'GetInputList':
        return { inputs: Object.entries(state.inputs).map(([n, i]) => ({ inputName: n, inputKind: i.kind })) };
      case 'GetInputMute': {
        const i = state.inputs[data.inputName];
        need(i && 'muted' in i, 'The specified input does not support audio');
        return { inputMuted: i.muted };
      }
      case 'SetInputMute': {
        const i = state.inputs[data.inputName];
        need(i && 'muted' in i, 'The specified input does not support audio');
        i.muted = !!data.inputMuted;
        emit('InputMuteStateChanged', { inputName: data.inputName, inputMuted: i.muted }, 8);
        return {};
      }
      case 'GetInputVolume': {
        const i = state.inputs[data.inputName];
        need(i && 'vol' in i, 'The specified input does not support audio');
        return { inputVolumeMul: i.vol, inputVolumeDb: 20 * Math.log10(i.vol || 1e-5) };
      }
      case 'SetInputVolume': {
        const i = state.inputs[data.inputName];
        need(i && 'vol' in i, 'The specified input does not support audio');
        i.vol = data.inputVolumeMul;
        emit('InputVolumeChanged', { inputName: data.inputName, inputVolumeMul: i.vol }, 8);
        return {};
      }
      case 'SetInputSettings': {
        const i = state.inputs[data.inputName];
        need(i, 'No source was found');
        i.settings = { ...(i.settings || {}), ...(data.inputSettings || {}) };
        return {};
      }
      case 'GetSceneItemList': {
        const list = state.items[data.sceneName];
        need(list, 'No source was found');
        return { sceneItems: list.map((it, i) => ({ sceneItemId: it.id, sourceName: it.source, sceneItemEnabled: it.enabled, sceneItemIndex: list.length - 1 - i, isGroup: false })).reverse() };
      }
      case 'GetSceneItemId': {
        const it = (state.items[data.sceneName] || []).find((x) => x.source === data.sourceName);
        need(it, 'No scene items were found');
        return { sceneItemId: it.id };
      }
      case 'GetSceneItemEnabled': {
        const it = (state.items[data.sceneName] || []).find((x) => x.id === data.sceneItemId);
        need(it, 'No scene item was found');
        return { sceneItemEnabled: it.enabled };
      }
      case 'SetSceneItemEnabled': {
        const it = (state.items[data.sceneName] || []).find((x) => x.id === data.sceneItemId);
        need(it, 'No scene item was found');
        it.enabled = !!data.sceneItemEnabled;
        emit('SceneItemEnableStateChanged', { sceneName: data.sceneName, sceneItemId: it.id, sceneItemEnabled: it.enabled }, 128);
        return {};
      }
      case 'GetStreamStatus': {
        const s = outputStatus(state.stream, state.streamStart);
        const secs = s.outputDuration / 1000;
        return { ...s, outputReconnecting: false, outputBytes: Math.round(secs * 750000), outputTotalFrames: Math.round(secs * 60), outputSkippedFrames: 0 };
      }
      case 'StartStream':
        need(!state.stream, 'Output already active');
        state.stream = true; state.streamStart = Date.now();
        emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }, 64);
        return {};
      case 'StopStream':
        need(state.stream, 'Output not active');
        state.stream = false;
        emit('StreamStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' }, 64);
        return {};
      case 'GetRecordStatus':
        return { ...outputStatus(state.record, state.recordStart), outputPaused: state.recordPaused };
      case 'StartRecord':
        state.record = true; state.recordPaused = false; state.recordStart = Date.now();
        emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' }, 64);
        return {};
      case 'StopRecord':
        state.record = false;
        emit('RecordStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' }, 64);
        return { outputPath: 'C:/mock/rec.mkv' };
      case 'PauseRecord':
        need(state.record && !state.recordPaused, 'Not recording');
        state.recordPaused = true;
        emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_PAUSED' }, 64);
        return {};
      case 'ResumeRecord':
        need(state.record && state.recordPaused, 'Not paused');
        state.recordPaused = false;
        emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_RESUMED' }, 64);
        return {};
      case 'GetReplayBufferStatus': return { outputActive: state.replay };
      case 'StartReplayBuffer':
      case 'StopReplayBuffer':
        state.replay = type === 'StartReplayBuffer';
        emit('ReplayBufferStateChanged', { outputActive: state.replay }, 64);
        return {};
      case 'SaveReplayBuffer':
        need(state.replay, 'Replay buffer is not active');
        emit('ReplayBufferSaved', { savedReplayPath: 'C:/mock/replay.mkv' }, 64);
        return {};
      case 'GetVirtualCamStatus': return { outputActive: state.vcam };
      case 'StartVirtualCam':
      case 'StopVirtualCam':
        state.vcam = type === 'StartVirtualCam';
        emit('VirtualcamStateChanged', { outputActive: state.vcam }, 64);
        return {};
      case 'GetStats':
        return { cpuUsage: 3.21, activeFps: 60, renderSkippedFrames: 2, outputSkippedFrames: 0 };
      default: {
        const e = new Error('Unknown request type'); e.code = 204; throw e;
      }
    }
  }

  wss.on('connection', (ws) => {
    const salt = crypto.randomBytes(16).toString('base64');
    const challenge = crypto.randomBytes(16).toString('base64');
    ws.subs = 0;
    ws.send(JSON.stringify({ op: 0, d: { obsWebSocketVersion: '5.0.0', rpcVersion: 1, authentication: password ? { salt, challenge } : undefined } }));
    ws.on('message', (raw) => {
      const { op, d } = JSON.parse(raw.toString());
      if (op === 1) {
        if (password && d.authentication !== b64(b64(password + salt) + challenge)) return ws.close(4009, 'Authentication failed.');
        ws.subs = d.eventSubscriptions == null ? 0x7ff : d.eventSubscriptions;
        clients.add(ws);
        ws.send(JSON.stringify({ op: 2, d: { negotiatedRpcVersion: 1 } }));
      } else if (op === 6) {
        let res;
        try {
          res = { op: 7, d: { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: true, code: 100 }, responseData: handle(d.requestType, d.requestData || {}) } };
        } catch (e) {
          res = { op: 7, d: { requestType: d.requestType, requestId: d.requestId, requestStatus: { result: false, code: e.code || 600, comment: e.message } } };
        }
        ws.send(JSON.stringify(res));
      }
    });
    ws.on('close', () => clients.delete(ws));
  });

  return { wss, state, close: () => new Promise((r) => { for (const c of clients) c.terminate(); wss.close(r); }) };
}

module.exports = { createMockObs };

if (require.main === module) {
  const port = Number(process.argv[2]) || 4475;
  const password = process.argv[3] ?? 'test123';
  createMockObs({ port, password });
  console.log(`mock OBS on ws://127.0.0.1:${port} password "${password}"`);
}
