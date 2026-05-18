import { useEffect } from 'react';
import { useUavStore } from './store/useUavStore';
import { commLink } from './services/CommLink';
import HudView from './components/HudView';
import { Battery, Signal, Navigation, ShieldAlert, Power, Cable, Wifi, Unplug } from 'lucide-react';
import { MapContainer, TileLayer, Marker, Popup, useMap, LayersControl, LayerGroup} from 'react-leaflet';

// 这是一个地图修正组件：它会在地图挂载后，强制刷新一下地图的大小
function FixMapCenter() {
  const map = useMap();
  
  useEffect(() => {
    // 延迟 100 毫秒，等外层 CSS Flex 布局彻底完成，再让地图重新计算中心
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 100);
    
    // 如果浏览器窗口大小改变，也刷新一下
    const handleResize = () => map.invalidateSize();
    window.addEventListener('resize', handleResize);
    
    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', handleResize);
    };
  }, [map]);
  
  return null;
}

export default function App() {
  const store = useUavStore();

  useEffect(() => {
    store.startMockData();
  }, []);

  return (
    // ✅ 替换为这行：
    <div className="fixed inset-0 p-4 flex flex-col gap-4 bg-[#0f172a] text-white overflow-hidden">
      
      {/* 顶部状态栏 - 固定高度 (shrink-0 防止被压缩) */}
      <header className="bg-slate-800 h-16 shrink-0 rounded-xl border border-slate-700 flex items-center justify-between px-6 shadow-lg">
        <div className="flex items-center gap-3 text-cyan-400 font-bold text-xl tracking-widest">
          <Navigation size={28} />
          <span>WEB GCS <span className="text-slate-500 text-sm">v1.0</span></span>
        </div>
        
        <div className="flex items-center gap-6 font-mono text-sm">
          
          {/* ========= 新增：通信连接控制区 ========= */}
          <div className="flex items-center gap-3 bg-slate-900 px-4 py-2 rounded-lg border border-slate-700">
            
            {/* 状态指示灯与字节统计 */}
            <div className="flex flex-col text-xs mr-2">
              <div className="flex items-center gap-1">
                <div className={`w-2 h-2 rounded-full ${store.connStatus === 'CONNECTED' ? 'bg-green-500 animate-pulse' : 'bg-red-500'}`}></div>
                <span className="text-slate-400 font-bold">{store.connStatus}</span>
              </div>
              <span className="text-slate-500">RX: {(store.bytesReceived / 1024).toFixed(1)} KB</span>
            </div>

            {store.connStatus === 'DISCONNECTED' ? (
              <>
                {/* 串口连接按钮 */}
                <button 
                  onClick={() => commLink.connectSerial(57600)}
                  className="flex items-center gap-1 bg-slate-700 hover:bg-slate-600 px-3 py-1.5 rounded transition-colors"
                >
                  <Cable size={16} /> USB
                </button>
                
                {/* 网络连接按钮 (这里先硬编码一个本地测试地址，后续可以做成弹窗输入) */}
                <button 
                  onClick={() => commLink.connectNetwork('ws://localhost:8080')}
                  className="flex items-center gap-1 bg-slate-700 hover:bg-slate-600 px-3 py-1.5 rounded transition-colors"
                >
                  <Wifi size={16} /> TCP/UDP
                </button>
              </>
            ) : (
              /* 断开连接按钮 */
              <button 
                onClick={() => commLink.disconnect()}
                className="flex items-center gap-1 bg-red-900/50 hover:bg-red-900 text-red-400 px-3 py-1.5 rounded transition-colors border border-red-800"
              >
                <Unplug size={16} /> Disconnect
              </button>
            )}
          </div>
          {/* ========= 新增区结束 ========= */}

          <div className="flex items-center gap-2 border-l border-slate-700 pl-6">
            <Signal className="text-green-400" size={20} />
            <span>GPS: {store.telemetry.gpsCount} SATS</span>
          </div>
          <div className="flex items-center gap-2">
            <Battery className={store.telemetry.battery > 30 ? "text-green-400" : "text-red-500"} size={20} />
            <span>{store.telemetry.battery}%</span>
          </div>
        </div>
      </header>

      {/* 主体工作区 - flex-1 让它撑满剩下的所有高度，min-h-0 是Flex布局防止溢出的关键！ */}
      <main className="flex-1 flex gap-4 min-h-0">
        
        {/* 左侧控制台：固定宽度 w-80 (320px)，高度自适应 */}
        <aside className="w-80 shrink-0 flex flex-col gap-4">
          
          <HudView />

          {/* 控制面板：flex-1 让它占满左侧剩余的高度 */}
          <div className="bg-slate-800 p-4 rounded-xl border border-slate-700 flex flex-col shadow-lg flex-1 min-h-0">
            <h3 className="text-slate-400 font-semibold mb-4 text-sm tracking-wider">COMMAND</h3>
            
            <div className="flex flex-col gap-3">
              <button 
                onClick={store.toggleArmed}
                className={`py-4 rounded-lg flex items-center justify-center gap-3 transition-all font-bold tracking-widest ${
                  store.telemetry.isArmed 
                  ? 'bg-red-600 hover:bg-red-500 text-white shadow-[0_0_15px_rgba(220,38,38,0.5)]' 
                  : 'bg-slate-700 hover:bg-slate-600 text-slate-300'
                }`}
              >
                <Power size={20} />
                {store.telemetry.isArmed ? 'DISARM (上锁)' : 'ARM (解锁)'}
              </button>

              <button className="bg-slate-700 hover:bg-slate-600 py-4 rounded-lg flex items-center justify-center gap-3 font-bold text-slate-300 transition-colors">
                <ShieldAlert size={20} />
                RTL (返航)
              </button>
            </div>

            {/* 底部信息栏 */}
            <div className="mt-auto border-t border-slate-700 pt-4">
               <div className="text-xs text-slate-500 mb-1">FLIGHT MODE</div>
               <div className="text-2xl font-mono font-bold text-cyan-400">{store.telemetry.flightMode}</div>
            </div>
          </div>
        </aside>

        {/* 右侧地图：flex-1 占据所有剩余的横向和纵向空间 */}
        <section className="flex-1 bg-slate-800 rounded-xl border border-slate-700 overflow-hidden relative shadow-lg">
           {/* 科技感蓝色滤镜遮罩 */}
           <div className="absolute inset-0 pointer-events-none bg-blue-900/10 z-[400]"></div>
           
          <MapContainer 
            center={[30.6586, 104.0648]}
            zoom={15} 
            style={{ height: '100%', width: '100%', zIndex: 0 }}
            zoomControl={false}
          >
            <FixMapCenter />

            {/* 加入右上角的图层切换控件 */}
            <LayersControl position="topright">
              
              {/* 选项 1：高德标准街道地图 (适合看城市道路) */}
              <LayersControl.BaseLayer checked name="标准街道地图">
                <TileLayer
                  url="http://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}"
                  attribution="&copy; 高德地图"
                />
              </LayersControl.BaseLayer>

              {/* 选项 2：ArcGIS 纯卫星地图 (你之前用的那个，干净无遮挡) */}
              <LayersControl.BaseLayer name="纯卫星影像">
                <TileLayer
                  url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                  attribution="&copy; Esri"
                />
              </LayersControl.BaseLayer>

              {/* 选项 3：混合地图 (卫星底图 + 高德路网覆盖层，最专业) */}
              <LayersControl.BaseLayer name="混合地图 (卫星+路网)">
                <LayerGroup>
                  {/* 底层：卫星影像 */}
                  <TileLayer
                    url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
                  />
                  {/* 表层：透明的路网和城市名字 */}
                  <TileLayer
                    url="http://webst01.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}"
                  />
                </LayerGroup>
              </LayersControl.BaseLayer>

            </LayersControl>

            {/* 无人机定位图标 */}
            <Marker position={[30.6586, 104.0648]}>
              <Popup>UAV Position</Popup>
            </Marker>
          </MapContainer>
        </section>
        
      </main>
    </div>
  );
}