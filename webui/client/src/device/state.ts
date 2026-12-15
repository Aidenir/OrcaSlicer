import type { operations } from '../api/schema.gen';
import { queryClient } from '../api/queryClient';

export type Devices = operations['listBambuDevices']['responses'][200]['content']['application/json'];
export const devicesKey = ['bambu-devices'] as const;
type Update = Pick<Devices[number], 'id' | 'revision'> & {
  patch: Devices[number]['state'];
  replace?: boolean;
};

// A gap or a missing device requires a new snapshot. Never apply partial data out of order.
export function mergeReport(devices: Devices, event: Update): Devices | undefined {
  const device = devices.find((item) => item.id === event.id);
  if (!device || !Number.isInteger(event.revision) || !event.patch) return;
  if (event.revision <= device.revision) return devices;
  if (event.revision !== device.revision + 1) return;
  const state = event.replace ? event.patch : { ...device.state, ...event.patch };
  return devices.map((item) => (item === device ? { ...item, revision: event.revision, state } : item));
}

export function applyBambuEvent(data: unknown) {
  const current = queryClient.getQueryData<Devices>(devicesKey);
  const next = current && data && typeof data === 'object' ? mergeReport(current, data as Update) : undefined;
  if (!next || queryClient.isFetching({ queryKey: devicesKey })) {
    void queryClient.invalidateQueries({ queryKey: devicesKey });
    return;
  }
  if (next !== current) queryClient.setQueryData(devicesKey, next);
}
