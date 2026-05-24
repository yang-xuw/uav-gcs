import { create } from 'zustand';
import type { ConnStatus, TelemetryData } from '../services/TauriBridge';

interface UavState {
  connStatus: ConnStatus['status'];
  connType: ConnStatus['connType'];
  bytesReceived: number;

  telemetry: TelemetryData;

  setConnectionStatus: (status: ConnStatus) => void;
  setBytesReceived: (total: number) => void;
  updateTelemetry: (data: TelemetryData) => void;
  toggleArmed: () => void;
}

export const useUavStore = create<UavState>((set) => ({
  connStatus: 'DISCONNECTED',
  connType: 'NONE',
  bytesReceived: 0,

  telemetry: {
    roll: 0,
    pitch: 0,
    yaw: 0,
    alt: 0,
    battery: 0,
    flightMode: 'UNKNOWN',
    isArmed: false,
    gpsCount: 0,
  },

  setConnectionStatus: (status) =>
    set({ connStatus: status.status, connType: status.connType }),

  setBytesReceived: (total) =>
    set({ bytesReceived: total }),

  updateTelemetry: (data) =>
    set((state) => ({ telemetry: { ...state.telemetry, ...data } })),

  toggleArmed: () =>
    set((state) => ({
      telemetry: { ...state.telemetry, isArmed: !state.telemetry.isArmed },
    })),
}));
