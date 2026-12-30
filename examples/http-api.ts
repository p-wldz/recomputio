import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { definePipeline, input } from '../src/index.js';

/** Local demonstration: one runtime serves execution, polling, and independent SSE clients. */
export function createDemoApi() {
  const pipeline = definePipeline('http-report', { inputs: { text: input<string>() } })
    .task('report', {
      dependencies: ['text'],
      progress: { total: 3 },
      execute: async ({ text }, ctx) => {
        for (const activity of ['Reading', 'Processing', 'Finishing']) {
          await ctx.setActivity(activity);
          await delay(50, undefined, { signal: ctx.signal });
          await ctx.progress.increment(activity);
        }
        return text.toUpperCase();
      },
    })
    .output(({ report }) => ({ report }))
    .build();

  function json(response: ServerResponse, status: number, body: unknown) {
    response.writeHead(status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(body));
  }

  async function route(request: IncomingMessage, response: ServerResponse) {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname;
    if (request.method === 'POST' && path === '/runs') {
      let body = '';
      request.setEncoding('utf8');
      for await (const chunk of request) {
        body += chunk;
        if (Buffer.byteLength(body) > 16_384) {
          json(response, 413, { error: 'Body exceeds 16 KiB' });
          return;
        }
      }
      let value: unknown;
      try {
        value = JSON.parse(body);
      } catch {
        json(response, 400, { error: 'Expected JSON' });
        return;
      }
      // TypeScript does not validate HTTP JSON. Narrow the boundary before calling the pipeline.
      if (
        typeof value !== 'object' ||
        value === null ||
        !('text' in value) ||
        typeof value.text !== 'string'
      ) {
        json(response, 400, { error: 'Expected { text: string }' });
        return;
      }
      const handle = await pipeline.startRun({ text: value.text });
      void handle.wait().catch((error: unknown) => console.error('Run failed', error));
      json(response, 202, { flowId: handle.flowId, runId: handle.runId });
      return;
    }

    const match = /^\/runs\/([^/]+)(\/events)?$/.exec(path);
    const runId = match?.[1];
    if (request.method !== 'GET' || !runId) {
      json(response, 404, { error: 'Route not found' });
      return;
    }
    const flow = await pipeline.loadByRun(runId).catch(() => undefined);
    if (!flow) {
      json(response, 404, { error: 'Run not found' });
      return;
    }
    if (!match?.[2]) {
      json(response, 200, await flow.getStatus(runId));
      return;
    }

    const controller = new AbortController();
    const disconnect = () => controller.abort();
    response.on('close', disconnect);
    response.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
    });
    response.flushHeaders();
    try {
      for await (const status of flow.watch(runId, { signal: controller.signal })) {
        if (!response.write(`event: status\ndata: ${JSON.stringify(status)}\n\n`)) {
          await once(response, 'drain', { signal: controller.signal });
        }
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        throw error;
      }
    } finally {
      controller.abort();
      response.off('close', disconnect);
      response.end();
    }
  }

  const server = createServer((request, response) => {
    void route(request, response).catch(() => {
      if (response.headersSent) {
        response.destroy();
      } else {
        json(response, 500, { error: 'Request failed' });
      }
    });
  });

  return {
    server,
    async close() {
      await pipeline.stop({ strategy: 'cancel' });
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
      });
      await pipeline.dispose();
    },
  };
}

if (process.argv.includes('--serve')) {
  const api = createDemoApi();
  api.server.listen(3000, '127.0.0.1', () => {
    console.log(
      'Local API: http://127.0.0.1:3000 (POST /runs, GET /runs/:id, GET /runs/:id/events)',
    );
  });
  process.once('SIGINT', () => {
    void api.close();
  });
}
