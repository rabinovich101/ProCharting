/**
 * Pure layout for the relations diagram.
 *
 * Produces SVG geometry from the foreign-key graph so the ERD can be rendered by a
 * server component with no client-side layout library. Deterministic: the same
 * input always yields the same coordinates, which is what makes it testable.
 */

export interface ErdColumnInput {
  isForeignKey: boolean;
  isPrimaryKey: boolean;
  name: string;
  type: string;
}

export interface ErdTableInput {
  columns: ErdColumnInput[];
  name: string;
  schema: string;
}

export interface ErdRelationInput {
  constraintName: string;
  sourceColumns: string[];
  sourceSchema: string;
  sourceTable: string;
  targetSchema: string;
  targetTable: string;
}

export interface ErdNode {
  columns: ErdColumnInput[];
  height: number;
  hiddenColumnCount: number;
  id: string;
  label: string;
  schema: string;
  table: string;
  width: number;
  x: number;
  y: number;
}

export interface ErdEdge {
  id: string;
  label: string;
  labelAnchor: "start" | "middle" | "end";
  labelX: number;
  labelY: number;
  path: string;
  sourceId: string;
  sourceX: number;
  sourceY: number;
  targetId: string;
  targetX: number;
  targetY: number;
}

export interface ErdLayout {
  edges: ErdEdge[];
  height: number;
  nodes: ErdNode[];
  width: number;
}

const NODE_WIDTH = 232;
const NODE_HEADER_HEIGHT = 28;
const NODE_ROW_HEIGHT = 17;
const NODE_PADDING_BOTTOM = 10;
const MAX_VISIBLE_COLUMNS = 8;
const COLUMN_GAP = 96;
const ROW_GAP = 28;
const MARGIN = 20;
const SAME_COLUMN_BOW = 44;
const PAIR_SEPARATION = 13;
/** Same-column edges bow left and hang their label further left again; both must fit. */
const LABEL_GUTTER = 78;
const LEFT_MARGIN = MARGIN + SAME_COLUMN_BOW + LABEL_GUTTER;

export const buildErdTableId = (schema: string, table: string): string => `${schema}.${table}`;

const measureNodeHeight = (visibleColumns: number, hasHiddenColumns: boolean): number =>
  NODE_HEADER_HEIGHT +
  (visibleColumns + (hasHiddenColumns ? 1 : 0)) * NODE_ROW_HEIGHT +
  NODE_PADDING_BOTTOM;

/**
 * Orders tables into columns so that related tables sit next to each other:
 * a breadth-first walk of the undirected FK graph, seeded by the most-connected
 * table of each component, then chunked into layers.
 */
const orderTables = (tables: ErdTableInput[], relations: ErdRelationInput[]): ErdTableInput[] => {
  const byId = new Map(tables.map((table) => [buildErdTableId(table.schema, table.name), table]));
  const neighbours = new Map<string, Set<string>>();

  for (const id of byId.keys()) {
    neighbours.set(id, new Set());
  }

  for (const relation of relations) {
    const sourceId = buildErdTableId(relation.sourceSchema, relation.sourceTable);
    const targetId = buildErdTableId(relation.targetSchema, relation.targetTable);

    if (!neighbours.has(sourceId) || !neighbours.has(targetId) || sourceId === targetId) {
      continue;
    }

    neighbours.get(sourceId)?.add(targetId);
    neighbours.get(targetId)?.add(sourceId);
  }

  const degreeOf = (id: string): number => neighbours.get(id)?.size ?? 0;
  const remaining = [...byId.keys()].sort((a, b) => degreeOf(b) - degreeOf(a) || a.localeCompare(b));
  const visited = new Set<string>();
  const ordered: ErdTableInput[] = [];

  for (const seed of remaining) {
    if (visited.has(seed)) {
      continue;
    }

    const queue = [seed];
    visited.add(seed);

    while (queue.length > 0) {
      const current = queue.shift() as string;
      const table = byId.get(current);

      if (table) {
        ordered.push(table);
      }

      const next = [...(neighbours.get(current) ?? [])]
        .filter((id) => !visited.has(id))
        .sort((a, b) => degreeOf(b) - degreeOf(a) || a.localeCompare(b));

      for (const id of next) {
        visited.add(id);
        queue.push(id);
      }
    }
  }

  return ordered;
};

/**
 * Two tables in the same column are joined by a bow drawn to their left, clear of the
 * boxes; tables in different columns are joined edge to edge. Labels ride next to the
 * source endpoint rather than at the midpoint, which on a stacked pair lands inside a box.
 */
const buildEdgeGeometry = (
  sourceX: number,
  sourceY: number,
  targetX: number,
  targetY: number,
  sameColumn: boolean,
  pairIndex = 0
): Pick<ErdEdge, "labelAnchor" | "labelX" | "labelY" | "path"> => {
  const separation = pairIndex * PAIR_SEPARATION;

  if (sameColumn) {
    const bowX = sourceX - SAME_COLUMN_BOW - separation;

    return {
      labelAnchor: "end",
      labelX: sourceX - 8,
      labelY: (sourceY + targetY) / 2 + separation,
      path: `M ${sourceX} ${sourceY} C ${bowX} ${sourceY}, ${bowX} ${targetY}, ${targetX} ${targetY}`,
    };
  }

  const goesRight = targetX >= sourceX;
  const distance = Math.max(Math.abs(targetX - sourceX) * 0.45, 32);
  const sourceControl = sourceX + (goesRight ? distance : -distance);
  const targetControl = targetX - (goesRight ? distance : -distance);

  return {
    labelAnchor: goesRight ? "start" : "end",
    labelX: sourceX + (goesRight ? 8 : -8),
    labelY: sourceY - 6 - separation,
    path: `M ${sourceX} ${sourceY} C ${sourceControl} ${sourceY}, ${targetControl} ${targetY}, ${targetX} ${targetY}`,
  };
};

/**
 * @param rowsPerColumn how many tables stack vertically before starting a new column.
 */
export const buildErdLayout = (
  tables: ErdTableInput[],
  relations: ErdRelationInput[],
  rowsPerColumn = 4
): ErdLayout => {
  if (tables.length === 0) {
    return { edges: [], height: MARGIN * 2, nodes: [], width: MARGIN * 2 };
  }

  const perColumn = Math.max(1, Math.trunc(rowsPerColumn));
  const ordered = orderTables(tables, relations);
  const nodes: ErdNode[] = [];
  const columnHeights: number[] = [];

  for (const [index, table] of ordered.entries()) {
    const columnIndex = Math.floor(index / perColumn);
    const visibleColumns = table.columns.slice(0, MAX_VISIBLE_COLUMNS);
    const hiddenColumnCount = table.columns.length - visibleColumns.length;
    const height = measureNodeHeight(visibleColumns.length, hiddenColumnCount > 0);
    const y = MARGIN + (columnHeights[columnIndex] ?? 0);

    columnHeights[columnIndex] = (columnHeights[columnIndex] ?? 0) + height + ROW_GAP;

    nodes.push({
      columns: visibleColumns,
      height,
      hiddenColumnCount,
      id: buildErdTableId(table.schema, table.name),
      label: table.name,
      schema: table.schema,
      table: table.name,
      width: NODE_WIDTH,
      x: LEFT_MARGIN + columnIndex * (NODE_WIDTH + COLUMN_GAP),
      y,
    });
  }

  const nodesById = new Map(nodes.map((node) => [node.id, node]));
  const edges: ErdEdge[] = [];
  const pairCounts = new Map<string, number>();

  for (const relation of relations) {
    const source = nodesById.get(buildErdTableId(relation.sourceSchema, relation.sourceTable));
    const target = nodesById.get(buildErdTableId(relation.targetSchema, relation.targetTable));

    if (!source || !target || source.id === target.id) {
      continue;
    }

    const id = `${relation.constraintName}:${source.id}:${target.id}`;
    const pairKey = `${source.id}|${target.id}`;
    const pairIndex = pairCounts.get(pairKey) ?? 0;
    pairCounts.set(pairKey, pairIndex + 1);

    const sameColumn = source.x === target.x;
    const sourceIsLeft = source.x < target.x;
    const sourceX = sameColumn ? source.x : sourceIsLeft ? source.x + source.width : source.x;
    const targetX = sameColumn ? target.x : sourceIsLeft ? target.x : target.x + target.width;
    const sourceY = source.y + NODE_HEADER_HEIGHT / 2;
    const targetY = target.y + NODE_HEADER_HEIGHT / 2;

    const geometry = buildEdgeGeometry(sourceX, sourceY, targetX, targetY, sameColumn, pairIndex);

    edges.push({
      id,
      label: relation.sourceColumns.join(", "),
      sourceId: source.id,
      sourceX,
      sourceY,
      targetId: target.id,
      targetX,
      targetY,
      ...geometry,
    });
  }

  const width = Math.max(...nodes.map((node) => node.x + node.width)) + MARGIN;
  const height = Math.max(...nodes.map((node) => node.y + node.height)) + MARGIN;

  return { edges, height, nodes, width };
};

export const ERD_GEOMETRY = {
  columnGap: COLUMN_GAP,
  headerHeight: NODE_HEADER_HEIGHT,
  maxVisibleColumns: MAX_VISIBLE_COLUMNS,
  nodeWidth: NODE_WIDTH,
  rowHeight: NODE_ROW_HEIGHT,
} as const;
