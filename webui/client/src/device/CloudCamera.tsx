import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n/store';
import { appId, getCloud, sdk } from './elegooLink';

type Remote = {
  uid: number;
  hasVideo: boolean;
  videoTrack?: { play: (element: HTMLElement, options: { fit: string }) => void; stop: () => void };
};
interface Viewer {
  join(app: string, serial: string, token: string, uid: number): Promise<void>;
  leave(): Promise<void>;
  setClientRole(role: string): Promise<void>;
  subscribe(user: Remote, media: string): Promise<void>;
  remoteUsers: Remote[];
  on(event: string, callback: (user: Remote, media: string) => void): void;
  removeAllListeners(): void;
}
interface VideoSDK {
  createClient(options: { mode: string; codec: string }): Viewer;
  setLogLevel(level: number): void;
  disableLogUpload(): void;
}
export function CloudCamera({ id }: { id: string }) {
  const { t } = useT();
  const [playing, setPlaying] = useState(false);
  const [status, setStatus] = useState<'waiting' | 'live' | 'failed'>('waiting');
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!playing) return;
    let cancelled = false,
      client: Viewer | undefined,
      watching: Remote | undefined;
    const fail = () => {
      if (!cancelled) setStatus('failed');
    };
    const timeout = window.setTimeout(fail, 30000);
    async function connect() {
      const video = await sdk<VideoSDK>('AgoraRTC');
      if (cancelled) return;
      const link = getCloud(id),
        credentials = link.creds;
      if (!credentials?.video || credentials.uid == null) throw new Error();
      video.setLogLevel(3);
      video.disableLogUpload?.();
      const c = (client = video.createClient({ mode: 'live', codec: 'vp8' }));
      async function show(user: Remote, media: string) {
        if (media !== 'video' || cancelled || watching) return;
        watching = user;
        try {
          await c.subscribe(user, media);
          if (cancelled || watching !== user || !container.current || !user.videoTrack) return;
          user.videoTrack.play(container.current, { fit: 'contain' });
          window.clearTimeout(timeout);
          setStatus('live');
        } catch {
          watching = undefined;
          fail();
        }
      }
      c.on('user-published', show);
      c.on('user-unpublished', (user, media) => {
        if (watching?.uid === user.uid && media === 'video') {
          watching = undefined;
          fail();
        }
      });
      await c.join(appId, link.serial, credentials.video, Number(credentials.uid));
      if (cancelled) {
        await c.leave();
        return;
      }
      await c.setClientRole('host');
      for (const user of c.remoteUsers) if (user.hasVideo) void show(user, 'video');
    }
    void connect().catch(fail);
    return () => {
      cancelled = true;
      window.clearTimeout(timeout);
      watching?.videoTrack?.stop();
      client?.removeAllListeners();
      void client?.leave().catch(() => undefined);
    };
  }, [id, playing]);
  return (
    <section className="live-camera">
      <h2>{t('Camera')}</h2>
      {playing && <div ref={container} className="camera-frame" style={{ aspectRatio: '16/9' }} />}
      {playing && status !== 'live' && (
        <p role="status">
          {status === 'failed'
            ? t('Cloud camera unavailable. Check the connection or close another viewer.')
            : t('Connecting to camera…')}
        </p>
      )}
      <div className="camera-bar">
        <button
          onClick={() => {
            setStatus('waiting');
            setPlaying(!playing);
          }}
        >
          {playing ? t('Close camera') : t('Open camera')}
        </button>
      </div>
    </section>
  );
}
