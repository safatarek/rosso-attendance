import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { Place } from "../shared/geo";
import { api } from "./api";
import { Field, Problem, useAction } from "./ui";

export function PlacePage({ place, onSaved }: { place: Place; onSaved: () => void }) {
  const [p, setP] = useState(place);
  const [link, setLink] = useState("");
  const [saved, setSaved] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<{ map: L.Map; pin: L.Marker; ring: L.Circle } | null>(null);
  const save = useAction();
  const find = useAction();
  const changed = JSON.stringify(p) !== JSON.stringify(place);

  const change = (x: Partial<Place>) => { setSaved(false); setP((old) => ({ ...old, ...x })); };

  useEffect(() => {
    const m = L.map(box.current!, { zoomControl: false, attributionControl: true }).setView([place.lat, place.lng], 17);
    m.attributionControl.setPrefix(false);
    L.control.zoom({ position: "bottomright" }).addTo(m);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "© OpenStreetMap contributors" }).addTo(m);
    const ring = L.circle([place.lat, place.lng], { radius: place.radiusM, className: "map-ring" }).addTo(m);
    const pin = L.marker([place.lat, place.lng], {
      draggable: true, autoPan: true, title: "Drag to move the workshop",
      icon: L.divIcon({ className: "map-pin", iconSize: [28, 28] }),
    }).addTo(m);
    pin.on("drag", () => ring.setLatLng(pin.getLatLng()));
    pin.on("dragend", () => {
      const { lat, lng } = pin.getLatLng();
      change({ lat: Number(lat.toFixed(7)), lng: Number(lng.toFixed(7)) });
    });
    map.current = { map: m, pin, ring };
    return () => { m.remove(); map.current = null; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const m = map.current;
    if (!m) return;
    m.pin.setLatLng([p.lat, p.lng]);
    m.ring.setLatLng([p.lat, p.lng]).setRadius(p.radiusM);
  }, [p.lat, p.lng, p.radiusM]);

  const goTo = (lat: number, lng: number) => { change({ lat, lng }); map.current?.map.setView([lat, lng], 17); };

  return (
    <div className="place">
      <div ref={box} className="map" />
      <form className="place-panel form" onSubmit={(e) => { e.preventDefault(); void save.run(async () => { await api("PUT", "/place", p); setSaved(true); onSaved(); }); }}>
        <h1>Workshop bubble</h1>
        <p>Phones inside the circle are at work. Drag the pin to the middle of the workshop.</p>
        <Field label={`Bubble size: ${p.radiusM} m from the pin`} hint={p.radiusM < 100 ? "Small bubbles can miss people indoors, where phone location is less exact. 100 m or more is safer." : "Large enough to cover the whole workshop and where people park."}>
          <input type="range" min={50} max={500} step={10} value={p.radiusM} onChange={(e) => change({ radiusM: Number(e.target.value) })} />
        </Field>
        <Field label="Move the pin with a Google Maps link or position">
          <span className="join-row">
            <input value={link} onChange={(e) => setLink(e.target.value)} placeholder="29.97144, 31.48535" />
            <button type="button" disabled={find.busy || !link.trim()} onClick={() => find.run(async () => {
              const r = await api<{ lat: number; lng: number }>("POST", "/place/find", { link });
              goTo(r.lat, r.lng);
              setLink("");
            })}>Find</button>
          </span>
        </Field>
        <Problem>{find.error}</Problem>
        <button type="button" onClick={() => find.run(() => new Promise<void>((ok, no) =>
          navigator.geolocation.getCurrentPosition(
            ({ coords }) => { goTo(Number(coords.latitude.toFixed(7)), Number(coords.longitude.toFixed(7))); ok(); },
            no, { enableHighAccuracy: true, timeout: 20_000 },
          )), () => "Your location could not be read. Allow location for this page, or drag the pin.")}>
          I'm at the workshop now, use my location
        </button>
        <Problem>{save.error}</Problem>
        <button className="primary" disabled={save.busy || !changed}>{saved && !changed ? "Bubble saved" : "Save bubble"}</button>
      </form>
    </div>
  );
}
