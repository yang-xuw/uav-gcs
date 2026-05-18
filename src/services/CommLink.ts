// src/services/CommLink.ts
import { useUavStore } from '../store/useUavStore';

class CommLink {
  private serialPort: SerialPort | null = null;
  private reader: ReadableStreamDefaultReader | null = null;
  private ws: WebSocket | null = null;

  // ================= 1. 串口连接 (Web Serial API) =================
  async connectSerial(baudRate = 57600) {
    try {
      // 1. 请求用户授权选择串口
      this.serialPort = await navigator.serial.requestPort();
      
      // 2. 打开串口
      await this.serialPort.open({ baudRate });
      useUavStore.getState().setConnectionStatus('CONNECTED', 'SERIAL');
      
      // 3. 开启读取循环
      this.reader = this.serialPort.readable?.getReader() || null;
      if (this.reader) {
        this.readSerialLoop();
      }
    } catch (error) {
      console.error('串口连接失败:', error);
      useUavStore.getState().setConnectionStatus('DISCONNECTED');
    }
  }

  private async readSerialLoop() {
    while (this.serialPort?.readable && this.reader) {
      try {
        const { value, done } = await this.reader.read();
        if (done) break;
        if (value) {
          // value 就是一个 Uint8Array 字节数组
          this.handleIncomingBytes(value);
        }
      } catch (error) {
        console.error('读取串口中断:', error);
        break;
      }
    }
    this.disconnect();
  }

  // ================= 2. 网络连接 (WebSocket) =================
  connectNetwork(url: string) {
    try {
      useUavStore.getState().setConnectionStatus('CONNECTING', 'NETWORK');
      this.ws = new WebSocket(url);
      this.ws.binaryType = 'arraybuffer'; // 关键：指定接收二进制数据

      this.ws.onopen = () => {
        useUavStore.getState().setConnectionStatus('CONNECTED', 'NETWORK');
      };

      this.ws.onmessage = (event) => {
        // 将 ArrayBuffer 转换为 Uint8Array
        const bytes = new Uint8Array(event.data);
        this.handleIncomingBytes(bytes);
      };

      this.ws.onclose = () => this.disconnect();
      this.ws.onerror = (err) => console.error('WebSocket Error:', err);
    } catch (error) {
      console.error('网络连接失败:', error);
      useUavStore.getState().setConnectionStatus('DISCONNECTED');
    }
  }

  // ================= 统一的数据处理入口 =================
  private handleIncomingBytes(bytes: Uint8Array) {
    // 【下一阶段任务】：这里将会把 bytes 喂给 pymavlink 解析器
    // 目前阶段二，我们只统计收到了多少字节，并在 UI 上显示出来，证明路通了
    useUavStore.getState().addBytesReceived(bytes.length);
    
    // 调试用：可以在控制台打印一下收到的十六进制数据
    // console.log(Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join(' '));
  }

  // ================= 断开连接 =================
  async disconnect() {
    // 关串口
    if (this.reader) {
      await this.reader.cancel();
      this.reader = null;
    }
    if (this.serialPort) {
      await this.serialPort.close();
      this.serialPort = null;
    }
    // 关网络
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    useUavStore.getState().setConnectionStatus('DISCONNECTED');
  }
}

export const commLink = new CommLink();