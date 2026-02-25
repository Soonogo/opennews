// OpenNews - OpenTelemetry Setup

import { NodeSDK } from "@opentelemetry/sdk-node";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME, ATTR_SERVICE_VERSION } from "@opentelemetry/semantic-conventions";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { ConsoleSpanExporter, BatchSpanProcessor, SimpleSpanProcessor } from "@opentelemetry/sdk-trace-base";
import { trace, SpanStatusCode, type Span } from "@opentelemetry/api";
import { isDebugMode } from "./logger.ts";

let sdk: NodeSDK | null = null;

export function initTelemetry() {
  const resource = resourceFromAttributes({
    [ATTR_SERVICE_NAME]: "opennews",
    [ATTR_SERVICE_VERSION]: "0.1.0",
  });

  const spanProcessors: any[] = [];

  // Console exporter only in debug mode
  if (isDebugMode()) {
    spanProcessors.push(new SimpleSpanProcessor(new ConsoleSpanExporter()));
  }

  // OTLP exporter if endpoint configured
  const otlpEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (otlpEndpoint) {
    spanProcessors.push(
      new BatchSpanProcessor(new OTLPTraceExporter({ url: `${otlpEndpoint}/v1/traces` }))
    );
  }

  if (spanProcessors.length === 0) {
    // No exporters configured, use noop
    return;
  }

  sdk = new NodeSDK({
    resource,
    spanProcessors,
  });

  sdk.start();
}

export async function shutdownTelemetry() {
  if (sdk) {
    await sdk.shutdown();
  }
}

export const tracer = trace.getTracer("opennews", "0.1.0");

/** Helper: wrap an async function in a span */
export async function withSpan<T>(
  name: string,
  attributes: Record<string, string | number | boolean>,
  fn: (span: Span) => Promise<T>
): Promise<T> {
  return tracer.startActiveSpan(name, { attributes }, async (span) => {
    try {
      const result = await fn(span);
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err: any) {
      span.setStatus({ code: SpanStatusCode.ERROR, message: err.message });
      span.recordException(err);
      throw err;
    } finally {
      span.end();
    }
  });
}
