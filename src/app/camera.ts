// The front camera, for the photo taken with each punch: the kiosk, and online shifts on the employee portal.
// No camera, a denied one or a failed photo never blocks a punch: it just goes through without a photo.
import { useEffect, useRef, useState } from "react";

const VIDEO = { video: { facingMode: "user", width: 640, height: 480 }, audio: false };

// One frame as a small JPEG, or null.
function frame(v: HTMLVideoElement | null) {
  if (!v?.videoWidth) return null;
  const c = document.createElement("canvas");
  c.width = 480;
  c.height = Math.round((v.videoHeight * 480) / v.videoWidth);
  c.getContext("2d")?.drawImage(v, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.7);
}

// On only while `active` (the kiosk: someone choosing an action; the portal: the "Clock in now?" dialog open). `off`: denied or
// missing, so the punch will go without a photo.
export function useCamera(active: boolean) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active || !navigator.mediaDevices?.getUserMedia) return;
    const video = videoRef.current;
    let stream: MediaStream | null = null, cancelled = false;
    navigator.mediaDevices.getUserMedia(VIDEO).then((s) => {
      if (cancelled) return s.getTracks().forEach((tr) => tr.stop());
      stream = s;
      if (video) { video.srcObject = s; video.play().catch(() => {}); }
    }).catch(() => { if (!cancelled) setFailed(true); /* no camera: the punch still goes through, without a photo */ });
    // Let go of the stream too, so a frame from this time can't be taken the next time it opens.
    return () => { cancelled = true; stream?.getTracks().forEach((tr) => tr.stop()); if (video) video.srcObject = null; setFailed(false); };
  }, [active]);
  const off = failed || (active && !globalThis.navigator?.mediaDevices?.getUserMedia);
  return { videoRef, off, capture: () => frame(videoRef.current) };
}
