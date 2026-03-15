// Example: integrate bindCaptureLoop to a renderer capture loop
// Place or import this example in a renderer that has permission to capture
// (e.g., a teacher UI). This demonstrates using getDisplayMedia and
// adjusting capture rate automatically when the agent requests throttle.

import { bindCaptureLoop } from './agent-capture-utils.js';

// Example capture function using a hidden canvas to snapshot a video track
async function createScreenCaptureProducer() {
  // Request display media (caller must be allowed in UI context)
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
  } catch (e) {
    console.error('getDisplayMedia failed:', e);
    return null;
  }

  const track = stream.getVideoTracks()[0];
  const video = document.createElement('video');
  video.autoplay = true;
  video.muted = true;
  video.playsInline = true;
  video.srcObject = new MediaStream([track]);
  await video.play().catch(() => {});

  const canvas = document.createElement('canvas');
  canvas.width = video.videoWidth || 1280;
  canvas.height = video.videoHeight || 720;
  const ctx = canvas.getContext('2d');

  // Example send: use existing IPC or socket path. Replace with your send function.
  async function sendFrame() {
    try {
      if (video.readyState < 2) return; // not enough data
      canvas.width = video.videoWidth || canvas.width;
      canvas.height = video.videoHeight || canvas.height;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      // small JPEG to reduce payload; tune quality as needed
      const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
      // Send via the agent's broadcast proxy or your signaling channel
      if (window && window.electronAPI && typeof window.electronAPI.sendBroadcastProxy === 'function') {
        window.electronAPI.sendBroadcastProxy({ type: 'screen-data', data: dataUrl });
      } else {
        // fallback: log or use a socket send
        console.log('Captured frame (len):', dataUrl.length);
      }
    } catch (e) {
      console.error('sendFrame error', e);
    }
  }

  return { stop: () => { try { track.stop(); } catch (e) {} } , sendFrame };
}

// Wire provider with bindCaptureLoop
export async function startExampleCapture(defaultFps = 15) {
  const producer = await createScreenCaptureProducer();
  if (!producer) throw new Error('Producer creation failed');

  // bindCaptureLoop expects an async function that performs capture+send
  const stop = bindCaptureLoop(async () => {
    await producer.sendFrame();
  }, { defaultFps });

  // Return a helper to stop both the capture and the interval
  return () => {
    try { stop(); } catch (e) {}
    try { producer.stop(); } catch (e) {}
  };
}

// If included directly in a page for quick test, start automatically
if (typeof window !== 'undefined' && window.location && window.location.search.includes('example-capture')) {
  startExampleCapture(15).then(stop => {
    console.log('Example capture started; call stop() to stop it');
    window.exampleCaptureStop = stop;
  }).catch(err => console.error('Example capture failed:', err));
}
