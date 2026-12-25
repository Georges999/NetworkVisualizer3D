import {
  Camera, CircleHelp, Cpu, Gamepad2, HardDrive, Laptop, Network, Printer, Router, Smartphone, Speaker, Tablet, Tv, type LucideIcon,
} from 'lucide-react';
import type { App, DeviceType } from '../../../shared/types.ts';

const DEVICE: Record<DeviceType, [LucideIcon, string]> = {
  router: [Router, 'Router'], computer: [Laptop, 'Computer'], phone: [Smartphone, 'Phone'], tablet: [Tablet, 'Tablet'], tv: [Tv, 'TV'],
  speaker: [Speaker, 'Speaker'], printer: [Printer, 'Printer'], camera: [Camera, 'Camera'], console: [Gamepad2, 'Game console'],
  storage: [HardDrive, 'Storage'], iot: [Cpu, 'Smart-home device'], network: [Network, 'Network equipment'], unknown: [CircleHelp, 'Unknown device'],
};
export const deviceLabel = (t: DeviceType) => DEVICE[t][1];

export function DeviceIcon({ type, size = 18 }: { type: DeviceType; size?: number }) {
  const [Icon] = DEVICE[type];
  return <Icon size={size} strokeWidth={1.6} aria-hidden />;
}

export function AppIcon({ app, size = 20 }: { app?: Pick<App, 'name' | 'icon'>; size?: number }) {
  if (app?.icon) return <img className="app-icon" src={app.icon} width={size} height={size} alt="" draggable={false} />;
  return <span className="app-icon letter" style={{ width: size, height: size, fontSize: size * 0.56 }} aria-hidden>{(app?.name ?? '?')[0].toUpperCase()}</span>;
}
