import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

// Match the stdio bundle's app alias and server-only rewrites in plain Node.
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') {
      return { shortCircuit: true, url: 'data:text/javascript,' };
    }
    if (specifier.startsWith('@/')) {
      return {
        shortCircuit: true,
        url: new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href,
      };
    }
    if (
      /^\.{1,2}\//.test(specifier) &&
      !/\.[a-z]+$/i.test(specifier) &&
      /\.tsx?$/.test(context.parentURL ?? '')
    ) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});

const { createProChartingMcpServer } = await import('../lib/mcp/server.ts');

function assertRecord(value: unknown): asserts value is Record<string, unknown> {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
}

function parseToolResultText(result: Awaited<ReturnType<Client['callTool']>>): string {
  assert.ok(Array.isArray(result.content));
  assert.equal(result.content.length, 1);
  const content = result.content[0];
  assertRecord(content);
  assert.equal(content.type, 'text');
  assert.equal(typeof content.text, 'string');
  assert.ok(typeof content.text === 'string');
  return content.text;
}

// The second scope is the one `app/api/mcp/route.ts` passes.
for (const scope of [{}, { durableBacktester: false, accountTools: false }]) {
  const surface = scope.durableBacktester === false ? 'anonymous HTTP' : 'stdio';

  test(`${surface} protocol advertises scanner capabilities and expanded scan options`, async (context) => {
    const client = new Client({ name: 'scanner-protocol-test', version: '1.0.0' });
    const server = createProChartingMcpServer(scope);
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    context.after(async () => {
      await client.close();
      await server.close();
    });
    await server.connect(serverTransport);
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const scanTool = tools.find((tool) => tool.name === 'scan_market');
    const capabilitiesTool = tools.find((tool) => tool.name === 'get_scanner_capabilities');
    assert.ok(scanTool);
    assert.ok(capabilitiesTool);
    assert.equal(capabilitiesTool.annotations?.readOnlyHint, true);
    assert.equal(capabilitiesTool.annotations?.idempotentHint, true);
    assert.equal(capabilitiesTool.annotations?.openWorldHint, false);

    const scanProperties = scanTool.inputSchema.properties;
    assertRecord(scanProperties);
    assertRecord(scanProperties.indexIds);
    assertRecord(scanProperties.filters);
    const filterSchema = scanProperties.filters.items;
    assertRecord(filterSchema);
    assert.equal(filterSchema.additionalProperties, false);
    assertRecord(filterSchema.properties);
    for (const option of [
      'targetTimeframe',
      'trendlineOptions',
      'volumeZoneOptions',
      'minStrength',
      'indicatorId',
      'indicatorHash',
      'withinDays',
      'values',
    ]) {
      assert.ok(option in filterSchema.properties, `${option} is discoverable`);
    }

    const networkCalls = context.mock.method(globalThis, 'fetch', async () => {
      throw new Error('Scanner discovery or invalid input must not access market data.');
    });
    const discovery = await client.callTool({ name: 'get_scanner_capabilities', arguments: {} });
    assert.notEqual(discovery.isError, true, parseToolResultText(discovery));
    const capabilities: unknown = JSON.parse(parseToolResultText(discovery));
    assertRecord(capabilities);
    assert.deepEqual(capabilities.filterParameters, filterSchema.properties);
    assert.ok(Array.isArray(capabilities.fields));
    const capabilityFields = capabilities.fields;
    assertRecord(filterSchema.properties.field);
    assert.deepEqual(
      capabilityFields.map((field) => {
        assertRecord(field);
        return field.field;
      }),
      filterSchema.properties.field.enum,
    );
    assert.ok(Array.isArray(capabilities.indexes));
    assertRecord(scanProperties.indexIds.items);
    assert.deepEqual(
      capabilities.indexes.map((index) => {
        assertRecord(index);
        return index.id;
      }),
      scanProperties.indexIds.items.enum,
    );
    assertRecord(capabilities.limits);
    assert.equal(capabilities.limits.filters, scanProperties.filters.maxItems);

    const requestedFields = [
      'vwap',
      'trendlineResistanceDistance',
      'srVolumeSupportDistance',
      'sma',
    ];
    const selectedDiscovery = await client.callTool({
      name: 'get_scanner_capabilities',
      arguments: { fields: requestedFields },
    });
    assert.notEqual(selectedDiscovery.isError, true, parseToolResultText(selectedDiscovery));
    const selectedCapabilities: unknown = JSON.parse(parseToolResultText(selectedDiscovery));
    assertRecord(selectedCapabilities);
    assert.deepEqual(
      selectedCapabilities.fields,
      requestedFields.map((requestedField) =>
        capabilityFields.find((field) => {
          assertRecord(field);
          return field.field === requestedField;
        }),
      ),
    );

    for (const { args, error } of [
      {
        args: { filters: [{ field: 'not_a_scanner_field', operator: 'gte', value: '1' }] },
        error: /filters\[0\].*invalid/i,
      },
      {
        args: { filters: [{ field: 'rsi', operator: 'gte', value: '' }] },
        error: /filters\[0\].*no active condition/i,
      },
      {
        args: { filters: [{ field: 'rsi', operator: 'gte', value: '50', typo: true }] },
        error: /filters\[0\].*unknown parameter "typo"/i,
      },
      {
        args: { filters: [{ field: 'rsi', operator: 'is', value: '', values: ['Finance'] }] },
        error: /filters\[0\].*invalid/i,
      },
      {
        args: { filters: [{ field: 'rsi', operator: 'gte', value: '50' }], limit: 0 },
        error: /limit must be an integer/i,
      },
      {
        args: { filters: [{ field: 'rsi', operator: 'gte', value: '50' }], indexIds: ['unknown'] },
        error: /indexIds must contain scanner index IDs/i,
      },
      {
        args: { assetGroups: null },
        error: /assetGroups must be a nonempty array/i,
      },
      {
        args: { assetGroups: ['stocks'], indexIds: null },
        error: /indexIds must contain scanner index IDs/i,
      },
      {
        args: { sort: null },
        error: /invalid scanner sort/i,
      },
    ]) {
      const result = await client.callTool({ name: 'scan_market', arguments: args });
      assert.equal(result.isError, true, JSON.stringify(args));
      assert.match(parseToolResultText(result), error);
    }
    const invalidDiscovery = await client.callTool({
      name: 'get_scanner_capabilities',
      arguments: { fields: ['not_a_scanner_field'] },
    });
    assert.equal(invalidDiscovery.isError, true);
    assert.equal(networkCalls.mock.callCount(), 0);
  });
}
