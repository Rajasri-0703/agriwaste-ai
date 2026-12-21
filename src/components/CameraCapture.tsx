import { Camera, Smartphone, Upload, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { fileToBase64DataUrl } from '../lib/api.ts';

interface CameraCaptureProps {
  previewDataUrl: string | null;
  onCapture: (dataUrl: string, mimeType: string) => void;
  labels: {
    openCamera: string;
    capturePhoto: string;
    closeCamera: string;
    mobileCameraBtn: string;
    uploadPhoto: string;
  };
}

export function CameraCapture({ previewDataUrl, onCapture, labels }: CameraCaptureProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const mobileCamInputRef = useRef<HTMLInputElement | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);

  const stopCamera = () => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) {
          track.stop();
        }
      }
    };
  }, []);

  const handleOpenCamera = async () => {
    setCameraError(null);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError(
        'Live browser camera is unavailable here. Use "Phone Camera" or "Upload Photo" below.',
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      });
    } catch (err) {
      const msg =
        err instanceof DOMException && err.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera permission in browser settings, or use Phone Camera / Upload Photo.'
          : 'Unable to start live camera stream on this device. Use Phone Camera or Upload Photo below.';
      setCameraError(msg);
    }
  };

  const handleTakeSnapshot = () => {
    const video = videoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return;
    const canvas = document.createElement('canvas');
    const maxDim = 1280;
    const scale = Math.min(1, maxDim / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    stopCamera();
    onCapture(dataUrl, 'image/jpeg');
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setCameraError(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const { dataUrl, mimeType } = await fileToBase64DataUrl(file);
      onCapture(dataUrl, mimeType);
    } catch (err) {
      setCameraError(err instanceof Error ? err.message : 'Failed to load image.');
    }
    e.target.value = '';
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-3">
        {!cameraOpen ? (
          <button
            type="button"
            onClick={handleOpenCamera}
            className="min-h-[48px] inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-emerald-700 text-white font-semibold text-sm hover:bg-emerald-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Camera className="w-4 h-4" />
            {labels.openCamera}
          </button>
        ) : (
          <button
            type="button"
            onClick={stopCamera}
            className="min-h-[48px] inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-slate-800 text-white font-semibold text-sm hover:bg-slate-900 transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <X className="w-4 h-4" />
            {labels.closeCamera}
          </button>
        )}

        <button
          type="button"
          onClick={() => mobileCamInputRef.current?.click()}
          className="min-h-[48px] inline-flex items-center gap-2 px-5 py-3 rounded-xl border border-emerald-700 bg-emerald-50 text-emerald-900 font-semibold text-sm hover:bg-emerald-100 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Smartphone className="w-4 h-4" />
          {labels.mobileCameraBtn}
        </button>

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className="min-h-[48px] inline-flex items-center gap-2 px-5 py-3 rounded-xl border border-slate-300 bg-white text-slate-800 font-semibold text-sm hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap shrink-0"
        >
          <Upload className="w-4 h-4" />
          {labels.uploadPhoto}
        </button>

        <input
          ref={mobileCamInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          onChange={handleFileChange}
          className="hidden"
        />

        <input
          ref={fileInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          onChange={handleFileChange}
          className="hidden"
        />
      </div>

      {cameraError && (
        <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-sm">
          {cameraError}
        </div>
      )}

      {cameraOpen && (
        <div className="rounded-2xl overflow-hidden border border-slate-200 bg-slate-950">
          <video ref={videoRef} playsInline muted className="w-full max-h-80 object-cover" />
          <div className="p-3 bg-slate-900 flex justify-center">
            <button
              type="button"
              onClick={handleTakeSnapshot}
              className="min-h-[48px] px-6 py-3 rounded-xl bg-emerald-600 text-white font-semibold text-sm hover:bg-emerald-500 transition-colors cursor-pointer inline-flex items-center gap-2"
            >
              <Camera className="w-4 h-4" />
              {labels.capturePhoto}
            </button>
          </div>
        </div>
      )}

      {!cameraOpen && previewDataUrl && (
        <div className="rounded-2xl overflow-hidden border border-slate-200 bg-white">
          <img
            src={previewDataUrl}
            alt="Captured agricultural waste"
            className="w-full max-h-80 object-cover"
          />
        </div>
      )}
    </div>
  );
}
