export interface IObjectTreeProps {
  items: Record<string, unknown>;
  labels?: Record<string, string>;
}

export interface IObjectTreeEmits {
  delete: [pathParts: string[]];
}

export interface IObjectTreeNodeProps {
  nodeKey: string;
  nodeValue: unknown;
  pathParts: string[];
  labels?: Record<string, string>;
  defaultExpanded?: boolean;
}

export interface IObjectTreeNodeEmits {
  delete: [pathParts: string[]];
}
