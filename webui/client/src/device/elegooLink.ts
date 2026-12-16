import { create } from 'zustand';
import { api, ApiError, unwrap } from '../api/client';
import type { operations } from '../api/schema.gen';
import type { Plan } from '../prepare/ams';
import type { CentauriOptions } from '../prepare/CentauriReview';
import type { Devices } from './state';

type Device = Devices[number];
type State = Device['state'];
type Credentials = { user: string | number; id: string; token: string; video?: string; uid?: number };
type Command = operations['controlPrinter']['requestBody']['content']['application/json'];
type LinkAction = operations['elegooLive']['requestBody']['content']['application/json']['action'];
type RecordData = Record<string, unknown>;
type Event = { publisher: string; message: string | Uint8Array; state: string };
interface Messenger {
  login(options: { token: string }): Promise<void>;
  logout(): Promise<void>;
  subscribe(channel: string, options: { withMessage: boolean; withPresence: boolean }): Promise<void>;
  renewToken(token: string): Promise<void>;
  addEventListener(name: string, cb: (event: Event) => void): void;
  publish(user: string, text: string, options: { channelType: string; customType: string }): Promise<void>;
}
export const appId = 'd035320941e34cd5bc4ec106eff05580';
const model = 'elegoo-elegoo-centauri-carbon-2';
const scripts = {
  AgoraRTM: [
    'agora-rtm@2.3.0/agora-rtm.js',
    'nEBEVgyI2NqZovBo9hYEVNyLzraxk3s+sBckZTrRBrQmzrOlRjbPxWAB/xT9U54s',
  ],
  AgoraRTC: [
    'agora-rtc-sdk-ng@4.22.0/AgoraRTC_N-production.js',
    'SnlzD5kVi6mj+Ynn1eiYHVK+0Z6jVXQcdQ9TBn5JrrflGJTXn3aVUunPsXBLW2p7',
  ],
} as const;
const loads = new Map<string, Promise<void>>();
export async function sdk<T>(name: keyof typeof scripts): Promise<T> {
  if (!loads.has(name)) {
    const [path, hash] = scripts[name];
    loads.set(
      name,
      new Promise<void>((resolve, reject) => {
        const tag = document.createElement('script');
        tag.src = 'https://cdn.jsdelivr.net/npm/' + path;
        tag.integrity = 'sha384-' + hash;
        tag.crossOrigin = 'anonymous';
        tag.referrerPolicy = 'no-referrer';
        tag.onload = () => resolve();
        tag.onerror = () => {
          loads.delete(name);
          tag.remove();
          reject(new Error('Could not load Agora.'));
        };
        document.head.appendChild(tag);
      }),
    );
  }
  await loads.get(name);
  return (window as unknown as Record<string, T>)[name]!;
}

const obj = (value: unknown): RecordData =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordData) : {};
const rows = (value: unknown) => (Array.isArray(value) ? value.map(obj) : []);
const number = (v: unknown) =>
  typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
const randomId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export const useCloudDevice = create<{ device?: Device }>(() => ({}));
export const isCloud = (id?: string) => !!id?.startsWith('elegoo-cloud-');
export function useWithCloud(devices?: Devices) {
  const cloud = useCloudDevice((s) => s.device);
  return cloud ? [...(devices ?? []), cloud] : (devices ?? []);
}
export function normalizeCloud(status: RecordData, canvas: RecordData, attrs: RecordData): State {
  const ms = obj(status.machine_status),
    ps = obj(status.print_status);
  const code = number(ms.status),
    sub = number(ms.sub_status);
  if (!Number.isInteger(code)) throw new Error('Missing CC2 status.');
  const state: State = {
    connection: 'online',
    gcode_state:
      code === 1
        ? 'IDLE'
        : code === 14
          ? 'FAILED'
          : code !== 2
            ? 'PREPARE'
            : sub === 2502 || sub === 2505
              ? 'PAUSE'
              : sub === 2077
                ? 'FINISH'
                : sub === 2504
                  ? 'FAILED'
                  : 'RUNNING',
    print_error: Array.isArray(ms.exception_status)
      ? Number(ms.exception_status.length > 0)
      : Number(ms.exception_status ?? 0),
    canvas: [],
    percent: number(ps.progress ?? ms.progress ?? 0),
    remaining_seconds: number(ps.remaining_time_sec ?? 0),
    layer_num: number(ps.current_layer ?? 0),
    total_layer_num: number(ps.total_layer ?? 0),
  };
  const diameter = number(
    status.nozzle_diameter ?? attrs.nozzle_diameter ?? obj(status.extruder).nozzle_diameter,
  );
  if (diameter > 0 && diameter < 2) state.nozzle_diameter = diameter;
  const fw = obj(attrs.software_version).ota_version;
  if (typeof fw === 'string') state.firmware = fw;
  for (const [key, prefix] of [
    ['extruder', 'nozzle'],
    ['heater_bed', 'bed'],
    ['box', 'chamber'],
  ] as const) {
    const heater = obj(status[key] ?? (key === 'box' ? status.ztemperature_sensor : undefined));
    if (Number.isFinite(number(heater.temperature))) state[`${prefix}_temper`] = number(heater.temperature);
    if (Number.isFinite(number(heater.target))) state[`${prefix}_target_temper`] = number(heater.target);
  }
  for (const [fan, key] of [
    ['fan', 'part_fan'],
    ['aux_fan', 'aux_fan'],
    ['box_fan', 'exhaust_fan'],
  ] as const) {
    const speed = number(obj(obj(status.fans)[fan]).speed);
    if (speed >= 0 && speed <= 255) state[key] = Math.round((speed * 100) / (speed > 1 ? 255 : 1));
  }
  if (status.led) state.lamp = !!Number(obj(status.led).status);
  if (status.gcode_move) state.speed_mode = number(obj(status.gcode_move).speed_mode);
  const info = obj(canvas.canvas_info ?? canvas);
  if (!Array.isArray(info.canvas_list)) throw new Error('Missing Canvas inventory.');
  if (info.auto_refill !== undefined) state.auto_refill = !!Number(info.auto_refill);
  for (const unit of rows(info.canvas_list)) {
    if (Number(unit.connected) !== 1) continue;
    for (const tray of rows(unit.tray_list)) {
      const u = number(unit.canvas_id),
        n = number(tray.tray_id),
        s = number(tray.status);
      if (
        !Number.isInteger(u) ||
        u < 0 ||
        u >= 8 ||
        !Number.isInteger(n) ||
        n < 0 ||
        n >= 4 ||
        ![1, 2].includes(s)
      )
        continue;
      const color = String(tray.filament_color ?? '')
        .replace(/^#/, '')
        .slice(0, 6);
      state.canvas!.push({
        unit: u,
        tray: n,
        loaded: s === 2,
        active: u === number(info.active_canvas_id) && n === number(info.active_tray_id),
        type: String(tray.filament_type ?? ''),
        color: /^[\da-f]{6}$/i.test(color) ? '#' + color : '#808080',
      });
    }
  }
  return state;
}
async function waitJob(id: string, timeout: number, progress?: (percent: number) => void) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const job = await unwrap(api.GET('/api/v1/jobs/{id}', { params: { path: { id } } }));
    if (job.state === 'done') return obj(job.result);
    if (job.state !== 'running') throw new Error(job.error || 'Elegoo Cloud request failed.');
    progress?.(job.percent ?? 0);
    await sleep(500);
  }
  throw new Error('Timed out. Check the printer before trying again.');
}

type Pending = { method: number; resolve: (data: RecordData) => void; reject: (e: Error) => void };
let current: CloudLink | undefined;
export function getCloud(id: string) {
  if (!current || current.device.id !== id) throw new Error('Reconnect to Elegoo Cloud.');
  return current;
}
export async function disconnectCloud() {
  const previous = current;
  current = undefined;
  useCloudDevice.setState({ device: undefined });
  await previous?.close();
}
export async function connectCloud(serial: string, name: string) {
  if (current) throw new Error('Close the current cloud connection first.');
  const link = (current = new CloudLink(serial, name));
  try {
    await link.open();
    return link.device.id;
  } catch (e) {
    await disconnectCloud();
    throw e;
  }
}
const lost = 'The cloud connection was lost. Check the printer before retrying.';
class CloudLink {
  serial: string;
  device: Device;
  creds?: Credentials;
  private owner = randomId();
  private client?: Messenger;
  private attrs: RecordData = {};
  private seq = Math.floor(Math.random() * 1000000000);
  private pending = new Map<number, Pending>();
  private timer?: number;
  private busy = false;
  private closed = false;
  private refresh?: Promise<void>;
  private download?: { task: string; progress: number; failed: boolean };
  constructor(serial: string, name: string) {
    this.serial = serial;
    this.device = {
      id: 'elegoo-cloud-' + serial,
      name: name + ' · Elegoo Cloud',
      model_id: model,
      transport: 'centauri',
      revision: 0,
      simulated: false,
      can_submit: true,
      state: { connection: 'connecting' },
      controls: { camera: true, bed: 110, nozzle: 300, chamber: 60, aux: true, exhaust: true },
    };
  }
  private async live<T>(action: LinkAction, data: RecordData = {}): Promise<T> {
    if (this.closed && action !== 'release') throw new Error(lost);
    return (await unwrap(
      api.POST('/api/v1/elegoo/live', {
        body: { action, serial: this.serial, owner: this.owner, ...data },
        cache: 'no-store',
        keepalive: action === 'release',
      }),
    )) as T;
  }
  private async authorize(action: 'connect' | 'renew') {
    const { job } = await unwrap(
      api.POST('/api/v1/elegoo/cloud', { body: { action, serial: this.serial, owner: this.owner } }),
    );
    const result = await waitJob(job, 55000);
    if (result.error === 'in_use')
      throw new Error('Another browser is using Elegoo Cloud. Close its connection first.');
    if (!result.ready) throw new Error('Sign in to Elegoo and check the linked printer.');
    const credentials = await this.live<Credentials>('credentials');
    if (!credentials.id || !credentials.token || !credentials.user)
      throw new Error('Missing cloud credentials.');
    return credentials;
  }
  private onMessage = ({ publisher, message }: Event) => {
    if (this.closed || publisher !== String(this.creds?.user) + this.serial) return;
    try {
      const data = obj(JSON.parse(typeof message === 'string' ? message : new TextDecoder().decode(message)));
      const result = obj(data.result ?? data.params);
      if (data.method === 6006) {
        if (this.download && result.taskID === this.download.task) {
          this.download.failed ||= !!Number(result.error_code);
          if (Number.isFinite(number(result.progress))) this.download.progress = number(result.progress);
        }
        return;
      }
      const pending = this.pending.get(Number(data.id));
      if (!pending || (data.method !== undefined && Number(data.method) !== pending.method)) return;
      if (
        data.error ||
        !data.result ||
        !Number.isFinite(Number(result.error_code ?? 0)) ||
        Number(result.error_code ?? 0) !== 0
      )
        pending.reject(new Error('The CC2 refused the request. Check the printer status.'));
      else pending.resolve(result);
    } catch {
      /* Ignore malformed messages. */
    }
  };
  private async request(method: number, params: RecordData = {}) {
    const c = this.client;
    if (!c || !this.creds || this.closed) throw new Error(lost);
    const id = ++this.seq,
      target = String(this.creds.user) + this.serial;
    let timer: number | undefined;
    try {
      return await new Promise<RecordData>((resolve, reject) => {
        this.pending.set(id, { method, resolve, reject });
        timer = window.setTimeout(
          () => reject(new Error('No response from the CC2. Check the printer before retrying.')),
          15000,
        );
        c.publish(target, JSON.stringify({ id, method, params }), {
          channelType: 'USER',
          customType: 'PlainText',
        }).catch(() => reject(new Error(lost)));
      });
    } finally {
      window.clearTimeout(timer);
      this.pending.delete(id);
    }
  }
  private update(state: State) {
    if (current !== this) return;
    this.device = { ...this.device, state, revision: this.device.revision + 1 };
    useCloudDevice.setState({ device: this.device });
  }
  private async read() {
    await this.live('heartbeat');
    const [status, canvas] = await Promise.all([this.request(1002), this.request(2005)]);
    const state = normalizeCloud(status, canvas, this.attrs);
    this.update(state);
    return state;
  }
  private poll = async () => {
    if (this.closed) return;
    try {
      if (!this.busy) {
        this.refresh = this.read().then(() => undefined);
        await this.refresh;
      } else await this.live('heartbeat');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'lost') await this.close();
      else if (!this.closed) this.update({ connection: 'offline' });
    } finally {
      this.refresh = undefined;
      if (!this.closed) this.timer = window.setTimeout(this.poll, 5000);
    }
  };
  async open() {
    const { RTM } = await sdk<{ RTM: new (app: string, id: string, options: RecordData) => Messenger }>(
      'AgoraRTM',
    );
    const creds = (this.creds = await this.authorize('connect'));
    const c = (this.client = new RTM(appId, String(creds.id), {
      presenceTimeout: 15,
      heartbeatInterval: 5,
      logLevel: 'error',
    }));
    c.addEventListener('message', this.onMessage);
    c.addEventListener('status', (e) => {
      if (!this.closed && ['FAILED', 'DISCONNECTED'].includes(e.state)) void this.close();
    });
    c.addEventListener('tokenPrivilegeWillExpire', () => {
      void this.authorize('renew')
        .then(async (next) => {
          await c.renewToken(next.token);
          this.creds = next;
        })
        .catch(() => this.close());
    });
    try {
      await c.login({ token: creds.token });
      await c.subscribe(String(creds.user), { withMessage: true, withPresence: true });
    } catch {
      throw new Error('Cloud login failed. Check whether another slicer is connected.');
    }
    this.attrs = await this.request(1001);
    if (
      !/^(elegoo)?(centauricarbon2(combo)?|cc2c?)$/i.test(
        String(this.attrs.machine_model).replace(/[ _-]/g, ''),
      )
    )
      throw new Error('The selected printer did not identify itself as a Centauri Carbon 2.');
    await this.read();
    this.timer = window.setTimeout(this.poll, 5000);
    window.addEventListener('pagehide', this.onHide);
  }
  private onHide = () => void disconnectCloud();
  async close() {
    if (this.closed) return;
    this.closed = true;
    window.removeEventListener('pagehide', this.onHide);
    window.clearTimeout(this.timer);
    this.update({ connection: 'offline' });
    for (const p of this.pending.values()) p.reject(new Error(lost));
    this.pending.clear();
    this.creds = undefined;
    await Promise.allSettled([this.client?.logout(), this.live('release')]);
  }
  private async exclusive<T>(op: () => Promise<T>) {
    if (this.busy || this.closed) throw new Error('The cloud printer is busy or disconnected.');
    this.busy = true;
    try {
      await this.refresh;
      return await op();
    } finally {
      this.busy = false;
    }
  }
  async library(action: 'list' | 'history' | 'delete', medium: string, offset: number, name?: string) {
    return this.exclusive(async () => {
      const state = await this.read();
      if (
        action === 'delete' &&
        (!['IDLE', 'FINISH'].includes(state.gcode_state ?? '') ||
          state.print_error ||
          !name ||
          !name.endsWith('.gcode') ||
          /[\\/\r\n]/.test(name))
      )
        throw new Error('Check the file and printer state.');
      const result =
        action === 'delete'
          ? await this.request(1047, { storage_media: medium, file_path: [name] })
          : action === 'history'
            ? await this.request(1036)
            : await this.request(1044, { storage_media: medium, offset, limit: 50 });
      return rows(action === 'history' ? result.history_task_list : result.file_list).map((row) => ({
        name: String(action === 'history' ? row.task_name : row.filename),
        size: typeof row.size === 'number' ? row.size : undefined,
        print_time: typeof row.print_time === 'number' ? row.print_time : undefined,
        task_status: typeof row.task_status === 'number' ? row.task_status : undefined,
      }));
    });
  }
  async control(control: Command) {
    return this.exclusive(async () => {
      const previous = this.device.state;
      const state = await this.read();
      if (
        previous.gcode_state !== state.gcode_state ||
        state.print_error !== previous.print_error ||
        JSON.stringify(previous.canvas) !== JSON.stringify(state.canvas)
      )
        throw new Error('Printer status changed. Review the current state.');
      const msg = await this.live<{ method: number; params: RecordData }>('prepare', { control, state });
      await this.request(msg.method, msg.params);
    });
  }
  async send(
    project: string,
    plan: Plan,
    canvas: CentauriOptions | undefined,
    progress: (value: number) => void,
    confirmStart: () => boolean,
  ) {
    return this.exclusive(async () => {
      if (plan.model_id !== model || plan.items.length !== 1 || plan.plate === null)
        throw new Error('Select one sliced CC2 plate.');
      const check = async (name: string) => {
        const state = await this.read();
        if (!['IDLE', 'FINISH'].includes(state.gcode_state ?? '') || state.print_error)
          throw new Error('Wait for the printer to become idle.');
        if (canvas)
          return this.live<{ method: number; params: RecordData }>('prepare', {
            name,
            state,
            project,
            plan,
            canvas,
          });
      };
      await check('review.gcode');
      const { job, name } = await this.live<{ job: string; name: string }>('upload', {
        project,
        plan,
        approved: true,
      });
      await waitJob(job, 930000, (n) => progress(Math.floor(n / 2)));
      await check(name);
      const file = await this.live<RecordData>('download', { name });
      const task = randomId();
      const download = (this.download = { task, progress: 0, failed: false });
      try {
        await this.request(1057, { ...file, taskID: task });
        const limit = Date.now() + 900000;
        while (!download.failed && download.progress !== 100) {
          if (this.closed || Date.now() > limit) throw new Error(lost);
          progress(50 + Math.floor(download.progress * 0.49));
          await sleep(500);
        }
        if (download.failed) throw new Error('The printer could not download the file.');
      } finally {
        this.download = undefined;
      }
      if (canvas && confirmStart()) {
        const msg = await check(name);
        if (!msg) throw new Error(lost);
        await this.request(msg.method, msg.params);
      }
      return { job };
    });
  }
}
