require('dotenv').config();
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { S3Client, PutObjectCommand, ListObjectsV2Command, CopyObjectCommand, DeleteObjectCommand } = require('@aws-sdk/client-s3');

class S3Service {
  constructor() {
    this.accountId = process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || 'cec4d9659f1d7bc6e069f3787a46ef0f';
    
    // Cloudflare R2 endpoint format: https://<account_id>.r2.cloudflarestorage.com
    const defaultR2Endpoint = this.accountId ? `https://${this.accountId}.r2.cloudflarestorage.com` : 'https://cec4d9659f1d7bc6e069f3787a46ef0f.r2.cloudflarestorage.com';
    this.endpoint = process.env.R2_ENDPOINT || process.env.S3_ENDPOINT || defaultR2Endpoint;
    
    this.accessKeyId = process.env.R2_ACCESS_KEY_ID || process.env.S3_ACCESS_KEY_ID || '';
    this.secretAccessKey = process.env.R2_SECRET_ACCESS_KEY || process.env.S3_SECRET_ACCESS_KEY || '';
    this.bucketName = process.env.R2_BUCKET_NAME || process.env.S3_BUCKET_NAME || 'frontpics-storage';
    this.publicUrl = process.env.R2_PUBLIC_URL || process.env.S3_PUBLIC_URL || 'https://photos.dev.frontpics.fi';
    this.region = process.env.R2_REGION || process.env.S3_REGION || 'auto';
    this.prefix = process.env.R2_PREFIX || process.env.S3_PREFIX || 'kotialy/';

    this.client = null;
    this.lastBackupAt = null;
    this.lastBackupStatus = 'idle';
    this.lastBackupError = null;
    this.backupIntervalTimer = null;

    if (this.accessKeyId && this.secretAccessKey) {
      this.initClient();
    }
  }

  initClient() {
    try {
      this.client = new S3Client({
        endpoint: this.endpoint,
        region: this.region,
        credentials: {
          accessKeyId: this.accessKeyId,
          secretAccessKey: this.secretAccessKey,
        },
        forcePathStyle: true,
      });
      console.log(`[R2] Initialized Cloudflare R2 client for bucket '${this.bucketName}' @ ${this.endpoint}`);
    } catch (err) {
      console.error('[R2] Initialization error:', err.message);
      this.client = null;
    }
  }

  isConfigured() {
    return Boolean(this.client && this.bucketName && this.accessKeyId && this.secretAccessKey);
  }

  /**
   * Upload a buffer or string to Cloudflare R2
   */
  async uploadFile(key, body, contentType = 'application/octet-stream') {
    if (!this.client) throw new Error('Cloudflare R2 client not configured');
    const fullKey = this.prefix ? `${this.prefix.replace(/\/+$/, '')}/${key.replace(/^\/+/, '')}` : key;

    const command = new PutObjectCommand({
      Bucket: this.bucketName,
      Key: fullKey,
      Body: body,
      ContentType: contentType,
    });

    await this.client.send(command);
    return {
      bucket: this.bucketName,
      key: fullKey,
      url: this.publicUrl ? `${this.publicUrl.replace(/\/+$/, '')}/${fullKey}` : `${this.endpoint}/${this.bucketName}/${fullKey}`,
    };
  }

  /**
   * Backup SQLite database to Cloudflare R2 (gzip compressed)
   * Max 2 copies strategy:
   * 1. kotialy-latest.db.gz (latest compressed snapshot)
   * 2. kotialy-previous.db.gz (previous compressed snapshot rotated before updating latest)
   * Any older or uncompressed legacy backup files are automatically pruned.
   */
  async backupDatabase() {
    if (!this.isConfigured()) {
      return { success: false, error: 'Cloudflare R2 not configured. Set R2_ACCESS_KEY_ID and R2_SECRET_ACCESS_KEY in .env.' };
    }

    const dbPath = process.env.DB_PATH || path.join(__dirname, 'data', 'kotialy.db');
    if (!fs.existsSync(dbPath)) {
      return { success: false, error: `Database file not found at ${dbPath}` };
    }

    if (this.lastBackupStatus === 'running') {
      return { success: false, error: 'Backup already in progress' };
    }

    this.lastBackupStatus = 'running';
    try {
      // WAL checkpoint so all committed transactions are in main file
      try {
        const { db } = require('./db');
        if (db && typeof db.exec === 'function') {
          db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
        }
      } catch {}

      const rawData = await fs.promises.readFile(dbPath);
      // Async gzip so compressing 300+ MB never blocks Node event loop / HTTP / MQTT
      const compressedData = await new Promise((resolve, reject) => {
        zlib.gzip(rawData, { level: 6 }, (err, buf) => (err ? reject(err) : resolve(buf)));
      });

      const latestRelKey = 'backups/kotialy-latest.db.gz';
      const previousRelKey = 'backups/kotialy-previous.db.gz';

      const fullLatestKey = this.prefix ? `${this.prefix.replace(/\/+$/, '')}/${latestRelKey}` : latestRelKey;
      const fullPreviousKey = this.prefix ? `${this.prefix.replace(/\/+$/, '')}/${previousRelKey}` : previousRelKey;

      // 1. Rotate current latest to previous if latest already exists
      try {
        const copyCmd = new CopyObjectCommand({
          Bucket: this.bucketName,
          CopySource: `${this.bucketName}/${fullLatestKey}`,
          Key: fullPreviousKey,
        });
        await this.client.send(copyCmd);
        console.log(`[R2] Rotated previous backup: ${fullLatestKey} -> ${fullPreviousKey}`);
      } catch (copyErr) {
        // Initial run or no latest exists yet - ignorable
      }

      // 2. Upload fresh gzip-compressed database snapshot to latest.db.gz
      const latestRes = await this.uploadFile(latestRelKey, compressedData, 'application/gzip');

      // 3. Also back up critical host/container configs (.env, tuya_keys.json, zigbee2mqtt, openvpn)
      const configRes = await this.backupConfigBundle();

      // 4. Prune any other legacy or old uncompressed backups (keeps strictly latest & previous of db + config)
      const keepKeys = [fullLatestKey, fullPreviousKey];
      if (configRes?.latestKey) keepKeys.push(configRes.latestKey);
      if (configRes?.previousKey) keepKeys.push(configRes.previousKey);
      await this.pruneExcessBackups(keepKeys);

      this.lastBackupAt = Date.now();
      this.lastBackupStatus = 'success';
      this.lastBackupError = null;

      console.log(`[R2] Database backup compressed & synced to Cloudflare R2 (${(compressedData.length / 1024 / 1024).toFixed(2)} MB, raw ${(rawData.length / 1024 / 1024).toFixed(2)} MB): ${latestRes.key}`);
      return {
        success: true,
        sizeBytes: compressedData.length,
        rawSizeBytes: rawData.length,
        latestKey: fullLatestKey,
        previousKey: fullPreviousKey,
        configBackup: configRes,
        uploadedAt: this.lastBackupAt,
      };
    } catch (err) {
      this.lastBackupStatus = 'error';
      this.lastBackupError = err.message;
      console.error('[R2] Database backup failed:', err);
      return { success: false, error: err.message };
    }
  }

  /**
   * Backup critical configuration & secrets bundle (.env, tuya_keys.json, zigbee2mqtt, openvpn)
   * as a single compressed tar.gz archive to Cloudflare R2 (keeps latest + previous).
   */
  async backupConfigBundle() {
    if (!this.isConfigured()) return { success: false, error: 'R2 not configured' };

    const { execFileSync } = require('child_process');
    const os = require('os');
    const stamp = Date.now();
    const stageDir = path.join(os.tmpdir(), `kotialy-config-stage-${stamp}`);
    const tmpArchive = path.join(os.tmpdir(), `kotialy-config-${stamp}.tar.gz`);

    const dbDir = path.dirname(process.env.DB_PATH || path.join(__dirname, 'data', 'kotialy.db'));
    const candidates = [
      { label: '.env', src: '/app/backup-sources/.env', dest: '.env' },
      { label: 'tuya_keys.json', src: path.join(dbDir, 'tuya_keys.json'), dest: 'tuya_keys.json' },
      { label: 'zigbee2mqtt', src: '/app/backup-sources/zigbee2mqtt', dest: 'zigbee2mqtt' },
      { label: 'openvpn', src: '/app/backup-sources/openvpn', dest: 'openvpn' },
    ];

    const included = [];
    try {
      fs.mkdirSync(stageDir, { recursive: true });
      for (const c of candidates) {
        if (!fs.existsSync(c.src)) continue;
        const dst = path.join(stageDir, c.dest);
        fs.cpSync(c.src, dst, {
          recursive: true,
          filter: (srcPath) => !srcPath.includes(`${path.sep}log${path.sep}`) && !srcPath.endsWith(`${path.sep}log`),
        });
        included.push(c.label);
      }

      if (included.length === 0) {
        return { success: false, error: 'No config sources found to archive' };
      }

      execFileSync('tar', ['-czf', tmpArchive, '-C', stageDir, '.'], { stdio: 'pipe', timeout: 30_000 });
      const bundleBuffer = fs.readFileSync(tmpArchive);

      const latestRelKey = 'backups/kotialy-config-latest.tar.gz';
      const previousRelKey = 'backups/kotialy-config-previous.tar.gz';
      const fullLatestKey = this.prefix ? `${this.prefix.replace(/\/+$/, '')}/${latestRelKey}` : latestRelKey;
      const fullPreviousKey = this.prefix ? `${this.prefix.replace(/\/+$/, '')}/${previousRelKey}` : previousRelKey;

      // Rotate previous config bundle if latest exists
      try {
        await this.client.send(new CopyObjectCommand({
          Bucket: this.bucketName,
          CopySource: `${this.bucketName}/${fullLatestKey}`,
          Key: fullPreviousKey,
        }));
      } catch {
        // Initial run
      }

      const uploaded = await this.uploadFile(latestRelKey, bundleBuffer, 'application/gzip');
      console.log(`[R2] Config bundle backed up to Cloudflare R2 (${(bundleBuffer.length / 1024).toFixed(1)} KB, included: ${included.join(', ')}): ${uploaded.key}`);
      return {
        success: true,
        sizeBytes: bundleBuffer.length,
        included,
        latestKey: fullLatestKey,
        previousKey: fullPreviousKey,
      };
    } catch (err) {
      console.error('[R2] Config bundle backup failed:', err.message);
      return { success: false, error: err.message };
    } finally {
      try {
        if (fs.existsSync(tmpArchive)) fs.unlinkSync(tmpArchive);
        if (fs.existsSync(stageDir)) fs.rmSync(stageDir, { recursive: true, force: true });
      } catch { }
    }
  }

  /**
   * Prunes all backups except the allowed keys (strictly maintains max 2 copies)
   */
  async pruneExcessBackups(keepKeys = []) {
    if (!this.isConfigured()) return;
    try {
      const prefix = `${this.prefix.replace(/\/+$/, '')}/backups/`;
      const listCmd = new ListObjectsV2Command({
        Bucket: this.bucketName,
        Prefix: prefix,
      });
      const response = await this.client.send(listCmd);
      const items = response.Contents || [];

      for (const item of items) {
        if (!keepKeys.includes(item.Key)) {
          console.log(`[R2] Pruning old backup: ${item.Key}`);
          const delCmd = new DeleteObjectCommand({
            Bucket: this.bucketName,
            Key: item.Key,
          });
          await this.client.send(delCmd);
        }
      }
    } catch (err) {
      console.warn('[R2] Pruning excess backups warning:', err.message);
    }
  }

  /**
   * Upload camera snapshot to Cloudflare R2
   */
  async uploadCameraSnapshot(imageBuffer, highRes = true) {
    if (!this.isConfigured() || !imageBuffer) return null;
    try {
      const key = `camera/${highRes ? 'snapshot-1080p.jpg' : 'snapshot-sub.jpg'}`;
      return await this.uploadFile(key, imageBuffer, 'image/jpeg');
    } catch (err) {
      console.error('[R2] Camera snapshot upload failed:', err.message);
      return null;
    }
  }

  /**
   * List backups stored in Cloudflare R2 (at most 2: latest + previous)
   */
  async listBackups() {
    if (!this.isConfigured()) return [];
    try {
      const prefix = `${this.prefix.replace(/\/+$/, '')}/backups/`;
      const command = new ListObjectsV2Command({
        Bucket: this.bucketName,
        Prefix: prefix,
      });

      const response = await this.client.send(command);
      return (response.Contents || []).map((item) => ({
        key: item.Key,
        sizeBytes: item.Size,
        lastModified: item.LastModified,
      }));
    } catch (err) {
      console.error('[R2] List backups failed:', err.message);
      return [];
    }
  }

  /**
   * Get Cloudflare R2 service status
   */
  getStatus() {
    return {
      provider: 'cloudflare-r2',
      configured: this.isConfigured(),
      accountId: this.accountId,
      bucket: this.bucketName,
      endpoint: this.endpoint,
      publicUrl: this.publicUrl,
      prefix: this.prefix,
      intervalMinutes: parseInt(process.env.BACKUP_INTERVAL_MINUTES || '720'),
      lastBackupAt: this.lastBackupAt,
      lastBackupStatus: this.lastBackupStatus,
      lastBackupError: this.lastBackupError,
    };
  }

  /**
   * Start periodic backup scheduler (default: 2x / day = 720 minutes)
   */
  startScheduler() {
    if (this.backupIntervalTimer) clearInterval(this.backupIntervalTimer);

    const intervalMinutes = parseInt(process.env.BACKUP_INTERVAL_MINUTES || '720');
    const intervalMs = Math.max(1, intervalMinutes) * 60 * 1000;

    console.log(`[R2] Käynnistetään Cloudflare R2 automaattinen varmuuskopiointi (${intervalMinutes} min / ${(intervalMinutes / 60).toFixed(0)} h välein)...`);

    // On boot, only run an immediate backup if the latest R2 backup is older than intervalMs
    if (this.isConfigured()) {
      setTimeout(async () => {
        try {
          const existing = await this.listBackups();
          const latestDb = existing.find((b) => b.key && b.key.endsWith('kotialy-latest.db.gz'));
          if (latestDb?.lastModified) {
            const ageMs = Date.now() - new Date(latestDb.lastModified).getTime();
            this.lastBackupAt = new Date(latestDb.lastModified).getTime();
            if (ageMs < intervalMs) {
              const nextInMin = Math.round((intervalMs - ageMs) / 60000);
              console.log(`[R2] Viimeisin varmuuskopio on tuore (${Math.round(ageMs / 60000)} min vanha) — seuraava ajastettu varmuuskopio n. ${nextInMin} min päästä.`);
              return;
            }
          }
          await this.backupDatabase();
        } catch {
          // ignore
        }
      }, 30_000);
    }

    this.backupIntervalTimer = setInterval(() => {
      this.backupDatabase().catch(() => {});
    }, intervalMs);
  }
}

module.exports = new S3Service();
