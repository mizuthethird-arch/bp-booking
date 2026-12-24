import { describe, expect, it, vi } from 'vitest';
import { startWorker } from '../../src/infrastructure/worker.js';

describe('startWorker', () => {
  it('runs again after a failure and stops', async () => {
    const task = vi.fn().mockRejectedValueOnce(new Error('first')).mockResolvedValue(undefined);
    const onError = vi.fn();
    const worker = startWorker([task], 5, onError);
    await vi.waitFor(() => expect(task.mock.calls.length).toBeGreaterThan(1));
    await worker.stop();
    const runs = task.mock.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(task).toHaveBeenCalledTimes(runs);
    expect(onError).toHaveBeenCalledOnce();
  });

  it('waits for the running task when it stops', async () => {
    let finish = (): void => undefined;
    const done = vi.fn();
    const task = () => new Promise<void>((resolve) => (finish = resolve)).then(done);
    const stopping = startWorker([task], 5, vi.fn()).stop();
    finish();
    await stopping;
    expect(done).toHaveBeenCalledOnce();
  });
});
