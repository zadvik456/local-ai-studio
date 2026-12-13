const path = require('path');
const fs = require('fs');

class TtsService {
  constructor(root, catalog, modelsDir, voicesDir) {
    this.ROOT = root;
    this.catalog = catalog;
    this.modelsDir = modelsDir;
    this.voicesDir = voicesDir;
    this.workerPath = path.join(root, "scripts", "workers", "tts-worker.py");
    this.proc = null;
  }

  getManifestPath(filename) {
    return path.join(this.modelsDir, filename);
  }

  readManifest(filename) {
    const p = this.getManifestPath(filename);
    if (!fs.existsSync(p)) return null;
    try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; }
  }

  // Helpers moved from serve.cjs
  getPathSize(p) {
    try { return fs.statSync(p).size; } catch (_) { return 0; }
  }

  formatBytes(bytes, decimals = 2) {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const dm = decimals < 0 ? 0 : decimals;
    const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(dm)) + ' ' + sizes[i];
  }

  listModels() {
    const catalog = this.catalog.map((model) => {
      const manifest = this.readManifest(model.filename);
      const installed = manifest ? manifest.installed === true : false;
      const pending = manifest ? manifest.pending === true : false;
      const manifestPath = this.getManifestPath(model.filename);
      const sizeBytes = installed ? this.getPathSize(manifestPath) : 0;
      return {
        ...model,
        ...(manifest || {}),
        installed,
        pending,
        sizeBytes,
        localSize: installed ? this.formatBytes(sizeBytes) : "",
        url: `chatterbox://install/${model.id}`,
        voiceCloning: model.voiceCloning === true,
      };
    });

    const known = new Set(catalog.map((model) => model.filename.toLowerCase()));
    let custom = [];
    try {
      // Scan for both .json manifests AND raw .gguf files for GGUF-based TTS
      const allFiles = fs.readdirSync(this.modelsDir);
      const customManifests = allFiles
        .filter((filename) => filename.toLowerCase().endsWith(".json") && !known.has(filename.toLowerCase()))
        .map((filename) => {
          const manifest = this.readManifest(filename) || {};
          const sizeBytes = this.getPathSize(path.join(this.modelsDir, filename));
          return {
            id: manifest.id || filename,
            name: manifest.name || filename,
            filename,
            modelId: manifest.modelId || "Custom TTS",
            dtype: manifest.dtype || "float32",
            format: manifest.format || "Custom TTS",
            size: this.formatBytes(sizeBytes),
            localSize: this.formatBytes(sizeBytes),
            sizeBytes,
            installed: true,
            recommended: false,
            custom: true,
          };
        });

      const customGgufs = allFiles
        .filter((filename) => filename.toLowerCase().endsWith(".gguf") && !known.has(filename.toLowerCase()))
        .map((filename) => {
          const sizeBytes = this.getPathSize(path.join(this.modelsDir, filename));
          return {
            id: filename,
            name: filename,
            filename,
            modelId: "GGUF-TTS",
            dtype: "gguf",
            format: "GGUF",
            size: this.formatBytes(sizeBytes),
            localSize: this.formatBytes(sizeBytes),
            sizeBytes,
            installed: true,
            recommended: false,
            custom: true,
          };
        });

      custom = [...customManifests, ...customGgufs];
    } catch (_) {}
    return [...catalog, ...custom];
  }

  installModel(modelIdOrFilename) {
    const catalogModel = this.catalog.find((m) => m.id === modelIdOrFilename || m.filename === modelIdOrFilename);
    if (!catalogModel) throw new Error("Unknown TTS model.");
    
    const manifestPath = this.getManifestPath(catalogModel.filename);
    const manifest = {
      ...catalogModel,
      installed: false,
      pending: true,
      createdAt: new Date().toISOString(),
    };
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    return manifest;
  }
}

module.exports = TtsService;
