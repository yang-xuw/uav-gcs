import type { CSSProperties, ReactNode } from 'react';

declare module 'react-leaflet' {
  interface MapContainerProps {
    center?: [number, number] | readonly [number, number];
    zoom?: number;
    style?: CSSProperties;
    children?: ReactNode;
    zoomControl?: boolean;
  }

  interface LayersControlProps {
    position?: 'topleft' | 'topright' | 'bottomleft' | 'bottomright';
    children?: ReactNode;
  }

  interface TileLayerProps {
    attribution?: string;
  }
}

export {};
