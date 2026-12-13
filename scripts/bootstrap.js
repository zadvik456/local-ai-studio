const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const MANIFEST = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'));

function detectHardware() {
  const platform = os.platform(); // win32, linux, darwin
  let gpu = 'cpu';

  if (platform === 'linux') {
    // Check for NVIDIA first, otherwise assume Vulkan (AMD/Intel) is available
    if (fs.existsSync('/proc/driver/nvidia/gpus')) gpu = 'cuda';
    else gpu = 'vulkan';
  } else if (platform === 'win32') {
    // Prefer CUDA if an NVIDIA driver is present, otherwise Vulkan
    let hasNvidia = false;
    try {
      const result = spawnSync('nvidia-smi', [], { encoding: 'utf8', stdio: 'pipe', windowsHide: true, timeout: 5000 });
      if (result.status === 0) hasNvidia = true;
    } catch (_) {
      const commonPath = 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe';
      if (fs.existsSync(commonPath)) hasNvidia = true;
    }
    gpu = hasNvidia ? 'cuda' : 'vulkan';
  } else if (platform === 'darwin') {
    gpu = os.arch() === 'arm64' ? 'metal' : 'cpu';
  }

  return { platform, gpu };
}

function verify() {
  const { platform, gpu } = detectHardware();
  console.log(`[Bootstrap] Detected: ${platform} / ${gpu}`);

  let missing = false;
  const backends = MANIFEST.backends;
  for (const type in backends) {
    const platformBackends = backends[type][platform];
    if (!platformBackends) {
      console.error(`[Bootstrap] No manifest entries for platform ${platform}, backend type ${type}`);
      missing = true;
      continue;
    }

    // Verify the detected backend first, then fall back to any available backend
    const detectedBinary = platformBackends[gpu] || platformBackends['cpu'];
    if (detectedBinary) {
      const detectedPath = path.join(ROOT, detectedBinary);
      if (fs.existsSync(detectedPath)) {
        console.log(`[Bootstrap] ${type} detected backend verified: ${detectedBinary}`);
        continue;
      }
    }

    // Detected backend missing; verify at least one backend binary exists
    const available = Object.entries(platformBackends).filter(([key, binary]) => {
      const fullPath = path.join(ROOT, binary);
      return fs.existsSync(fullPath);
    });

    if (available.length === 0) {
      console.error(`[Bootstrap] Missing all ${type} backend binaries for ${platform}. Expected one of: ${Object.values(platformBackends).join(', ')}`);
      missing = true;
    } else {
      console.log(`[Bootstrap] ${type} fallback backends available: ${available.map(([k]) => k).join(', ')}`);
    }
  }

  if (missing) {
    process.exit(1);
  }
  console.log('[Bootstrap] All required binaries verified.');
}

verify();
