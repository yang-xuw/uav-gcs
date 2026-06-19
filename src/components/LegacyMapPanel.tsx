import { useEffect } from 'react';
import { LayerGroup, LayersControl, MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet';

function FixMapCenter() {
  const map = useMap();

  useEffect(() => {
    const timer = setTimeout(() => {
      map.invalidateSize();
    }, 100);

    const handleResize = () => map.invalidateSize();
    window.addEventListener('resize', handleResize);

    return () => {
      clearTimeout(timer);
      window.removeEventListener('resize', handleResize);
    };
  }, [map]);

  return null;
}

export default function LegacyMapPanel() {
  return (
    <>
      <div className="absolute inset-0 pointer-events-none bg-blue-900/10 z-[400]" />

      <MapContainer
        center={[30.6586, 104.0648]}
        zoom={15}
        style={{ height: '100%', width: '100%', zIndex: 0 }}
        zoomControl={false}
      >
        <FixMapCenter />

        <LayersControl position="topright">
          <LayersControl.BaseLayer checked name="Street Map">
            <TileLayer
              url="http://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}"
              attribution="&copy; Gaode"
            />
          </LayersControl.BaseLayer>

          <LayersControl.BaseLayer name="Satellite">
            <TileLayer
              url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
              attribution="&copy; Esri"
            />
          </LayersControl.BaseLayer>

          <LayersControl.BaseLayer name="Hybrid (Satellite + Streets)">
            <LayerGroup>
              <TileLayer
                url="https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
              />
              <TileLayer
                url="http://webst01.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}"
              />
            </LayerGroup>
          </LayersControl.BaseLayer>
        </LayersControl>

        <Marker position={[30.6586, 104.0648]}>
          <Popup>UAV Position</Popup>
        </Marker>
      </MapContainer>
    </>
  );
}
