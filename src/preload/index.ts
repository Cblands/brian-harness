import { contextBridge, ipcRenderer } from 'electron';
import type { HarnessBridge, InvokeResult, PushChannel } from '@shared/ipc';

// Record<PushChannel, true> makes the compiler insist every push channel is listed here.
const PUSH_CHANNEL_SET: Record<PushChannel, true> = {
  'chat:event': true,
  'inbox:changed': true,
  'usage:changed': true,
  'accounts:changed': true,
  'providers:changed': true,
  'prs:changed': true,
  'jobs:changed': true,
  'models:changed': true,
  'conversations:changed': true,
  'app:navigate': true,
  'theme:changed': true,
  'autonomy:changed': true,
  'agents:changed': true,
  'brain:changed': true,
  'pipelines:changed': true,
  'mcp:changed': true,
  'skills:changed': true,
  'oncall:changed': true,
  'discussions:changed': true,
};
const PUSH_CHANNELS = Object.keys(PUSH_CHANNEL_SET) as PushChannel[];

const bridge: HarnessBridge = {
  async invoke(channel, ...args) {
    const res = (await ipcRenderer.invoke(channel, args[0])) as InvokeResult<never>;
    if (!res.ok) throw new Error(res.error);
    return res.value;
  },
  on(channel, listener) {
    if (!PUSH_CHANNELS.includes(channel)) throw new Error(`Unknown push channel ${channel}`);
    const wrapped = (_e: Electron.IpcRendererEvent, payload: unknown) => (listener as (p: unknown) => void)(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
};

contextBridge.exposeInMainWorld('harness', bridge);
