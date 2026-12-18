import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs/promises';
import * as path from 'path';

// Mock Paseo dependencies
vi.mock('@paseo/core', () => {
  return {
    PaseoPlugin: class {
      logger = {
        info: vi.fn(),
        error: vi.fn(),
        warn: vi.fn(),
      };
      constructor(public config: any) {}
      async activate() {}
      async deactivate() {}
    },
  };
});

import { PaseoSessionLoggerPlugin } from './index';


describe('PaseoSessionLoggerPlugin', () => {
  const testLogDir = path.join(process.cwd(), 'test-session-logs');

  beforeEach(async () => {
    process.env.PASEO_LOG_DIR = testLogDir;
  });

  afterEach(async () => {
    try {
      await fs.rm(testLogDir, { recursive: true, force: true });
    } catch (e) {
      // Ignore cleanup errors
    }
  });

  it('should create log directory on activation', async () => {
    const plugin = new PaseoSessionLoggerPlugin();
    await plugin.activate();
    const dirExists = await fs.stat(testLogDir).catch(() => null);
    expect(dirExists?.isDirectory()).toBe(true);
  });

  it('should save session to JSON file on session end', async () => {
    const plugin = new PaseoSessionLoggerPlugin();
    await plugin.activate();
    
    const mockSession = {
      id: 'test-session-123',
      status: 'completed',
    } as any;

    await plugin.onSessionEnd(mockSession);

    const files = await fs.readdir(testLogDir);
    const logFile = files.find(f => f.startsWith('session-test-session-123'));
    expect(logFile).toBeDefined();

    if (logFile) {
      const content = await fs.readFile(path.join(testLogDir, logFile), 'utf-8');
      const parsed = JSON.parse(content);
      expect(parsed.id).toBe('test-session-123');
    }
  });

  it('should not save session when disabled', async () => {
    const plugin = new PaseoSessionLoggerPlugin();
    await plugin.activate();
    plugin.setEnabled(false);
    
    const mockSession = {
      id: 'test-session-disabled',
      status: 'completed',
    } as any;

    await plugin.onSessionEnd(mockSession);

    const files = await fs.readdir(testLogDir).catch(() => []);
    const logFile = files.find(f => f.startsWith('session-test-session-disabled'));
    expect(logFile).toBeUndefined();
  });

  it('should rotate logs when enabled and limit exceeded', async () => {
    const plugin = new PaseoSessionLoggerPlugin({ rotateLogs: true, maxLogFiles: 2 });
    await plugin.activate();

    // Create 3 dummy log files
    for (let i = 1; i <= 3; i++) {
      const mockSession = { id: `session-${i}`, status: 'completed' } as any;
      await plugin.onSessionEnd(mockSession);
      // Wait slightly to ensure different timestamps
      await new Promise(r => setTimeout(r, 10));
    }

    const files = await fs.readdir(testLogDir);
    const logFiles = files.filter(f => f.startsWith('session-'));
    expect(logFiles.length).toBeLessThanOrEqual(2);
  });
});
