// src/store/useUavStore.ts
import { create } from 'zustand';

type ConnStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED';
type ConnType = 'NONE' | 'SERIAL' | 'NETWORK';

interface UavState {
  // 通信状态
  connStatus: ConnStatus;
  connType: ConnType;
  bytesReceived: number; // 统计收到的总字节数
  
  telemetry: {
    roll: number; pitch: number; yaw: number; alt: number;
    battery: number; flightMode: string; isArmed: boolean; gpsCount: number;
  };
  
  // 方法
  setConnectionStatus: (status: ConnStatus, type?: ConnType) => void;
  addBytesReceived: (count: number) => void;
  toggleArmed: () => void;
  startMockData: () => void;
}

export const useUavStore = create<UavState>((set) => ({
  connStatus: 'DISCONNECTED',
  connType: 'NONE',
  bytesReceived: 0,
  
  telemetry: { roll: 0, pitch: 0, yaw: 0, alt: 100, battery: 98, flightMode: 'STABILIZE', isArmed: false, gpsCount: 12 },

  setConnectionStatus: (status, type) => set((state) => ({ 
    connStatus: status, 
    connType: type || state.connType 
  })),

  addBytesReceived: (count) => set((state) => ({ 
    bytesReceived: state.bytesReceived + count 
  })),

  toggleArmed: () => set((state) => ({ telemetry: { ...state.telemetry, isArmed: !state.telemetry.isArmed } })),

  startMockData: () => {
    let tick = 0;
    setInterval(() => {
      tick += 0.05;
      set((state) => ({
        telemetry: {
          ...state.telemetry,
          roll: Math.sin(tick) * 15, pitch: Math.cos(tick * 0.8) * 10,
          yaw: (state.telemetry.yaw + 0.5) % 360, alt: 100 + Math.sin(tick * 0.2) * 2,
        }
      }));
    }, 50);
  }
}));