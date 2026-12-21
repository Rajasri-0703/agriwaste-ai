import L from 'leaflet';
import { useEffect, useRef } from 'react';

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  label: string;
  sublabel?: string;
  kind: 'farmer' | 'factory' | 'driver' | 'pin';
}

interface LeafletMapProps {
  center: [number, number];
  zoom?: number;
  markers?: MapMarker[];
  polyline?: Array<[number, number]>;
  selectable?: boolean;
  onSelectLocation?: (lat: number, lng: number) => void;
  heightClass?: string;
}

function createMarkerIcon(kind: MapMarker['kind']) {
  const colors: Record<MapMarker['kind'], { bg: string; border: string; text: string }> = {
    farmer: { bg: '#15803d', border: '#ffffff', text: 'F' },
    factory: { bg: '#0f172a', border: '#ffffff', text: 'I' },
    driver: { bg: '#d97706', border: '#ffffff', text: 'L' },
    pin: { bg: '#16a34a', border: '#ffffff', text: 'P' },
  };
  const style = colors[kind];
  return L.divIcon({
    className: 'agriwaste-map-marker',
    html: `<div style="width:30px;height:30px;border-radius:9999px;background:${style.bg};border:2.5px solid ${style.border};color:#fff;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:12px;box-shadow:0 2px 6px rgba(0,0,0,0.28);">${style.text}</div>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
  });
}

export function LeafletMap({
  center,
  zoom = 10,
  markers = [],
  polyline = [],
  selectable = false,
  onSelectLocation,
  heightClass = 'h-72',
}: LeafletMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const onSelectRef = useRef(onSelectLocation);
  onSelectRef.current = onSelectLocation;

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center,
      zoom,
      scrollWheelZoom: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;

    if (selectable) {
      map.on('click', (e: L.LeafletMouseEvent) => {
        onSelectRef.current?.(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
      });
    }

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, [selectable]);

  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();

    for (const m of markers) {
      if (!Number.isFinite(m.lat) || !Number.isFinite(m.lng)) continue;
      const marker = L.marker([m.lat, m.lng], { icon: createMarkerIcon(m.kind) });
      const popupEl = document.createElement('div');
      const strong = document.createElement('strong');
      strong.textContent = m.label;
      popupEl.appendChild(strong);
      if (m.sublabel) {
        const sub = document.createElement('div');
        sub.style.fontSize = '12px';
        sub.style.color = '#475569';
        sub.style.marginTop = '2px';
        sub.textContent = m.sublabel;
        popupEl.appendChild(sub);
      }
      marker.bindPopup(popupEl);
      marker.addTo(group);
    }

    if (polyline.length >= 2) {
      L.polyline(polyline, {
        color: '#15803d',
        weight: 4,
        opacity: 0.85,
        dashArray: '8 6',
      }).addTo(group);
    }

    if (markers.length > 1) {
      const bounds = L.latLngBounds(markers.map((m) => [m.lat, m.lng] as [number, number]));
      if (bounds.isValid()) {
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
      }
    } else if (markers.length === 1) {
      map.setView([markers[0].lat, markers[0].lng], Math.max(map.getZoom(), zoom));
    } else {
      map.setView(center, zoom);
    }
  }, [center[0], center[1], zoom, JSON.stringify(markers), JSON.stringify(polyline)]);

  return (
    <div
      ref={containerRef}
      className={`w-full ${heightClass} rounded-xl border border-slate-200 overflow-hidden bg-slate-100`}
    />
  );
}
