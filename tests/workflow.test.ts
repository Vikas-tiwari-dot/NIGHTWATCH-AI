import { describe, expect, it } from "vitest";
import { nightwatchWorkflow } from "../src/omega/workflow.js";

const graph = nightwatchWorkflow.workflow as unknown as {
  id: string;
  nodes: Array<{
    id: string;
    kind: string;
    config?: {
      agent?: {
        id?: string;
        model?: string;
        instructions?: string;
      };
      input?: string;
    };
  }>;
  edges: Array<{
    source: string;
    target: string;
  }>;
  entryNodeIds: string[];
  outputNodeId: string;
};

describe("NIGHTWATCH AI workflow", () => {
  it("defines the expected workflow", () => {
    expect(graph.id).toBe("nightwatch-ai-engineering-workflow");
    expect(graph.entryNodeIds).toEqual(["input"]);
    expect(graph.outputNodeId).toBe("output");
  });

  it("contains all four workflow nodes in order", () => {
    expect(graph.nodes.map((node) => node.id)).toEqual([
      "input",
      "scanner",
      "fixer",
      "output"
    ]);
  });

  it("uses the correct node types", () => {
    expect(graph.nodes.map((node) => node.kind)).toEqual([
      "input",
      "agent",
      "agent",
      "output"
    ]);
  });

  it("connects the workflow sequentially", () => {
    expect(
      graph.edges.map(({ source, target }) => [source, target])
    ).toEqual([
      ["input", "scanner"],
      ["scanner", "fixer"],
      ["fixer", "output"]
    ]);
  });

  it("configures the scanner agent correctly", () => {
    const scanner = graph.nodes.find((node) => node.id === "scanner");

    expect(scanner?.config?.agent?.id).toBe("nightwatch-scanner");
    expect(scanner?.config?.agent?.model).toBe(
      "groq:openai/gpt-oss-120b"
    );
    expect(scanner?.config?.agent?.instructions).toContain(
      "Never invent findings"
    );
  });

  it("gives the scanner the bounded workflow input and asks for self-contained excerpts", () => {
    const scanner = graph.nodes.find((node) => node.id === "scanner");

    expect(scanner?.config?.input).toContain("{{input}}");
    expect(scanner?.config?.input).toContain("verbatim");
    expect(scanner?.config?.agent?.instructions).toContain("excerpt");
    expect(scanner?.config?.agent?.instructions).toContain(
      "does NOT receive the original input"
    );
  });

  it("does not hand the original workflow input to the fixer", () => {
    const fixer = graph.nodes.find((node) => node.id === "fixer");
    const template = fixer?.config?.input ?? "";

    expect(template).toContain("{{nodes.scanner.content}}");
    expect(template).not.toContain("{{input}}");
    expect(template).not.toMatch(/\{\{\s*(input|nodes\.input)/);
    expect(fixer?.config?.agent?.instructions).toContain(
      "do NOT receive the original source input"
    );
    expect(fixer?.config?.agent?.instructions).toContain(
      "code excerpt"
    );
  });

  it("configures the fixer to propose changes without applying them", () => {
    const fixer = graph.nodes.find((node) => node.id === "fixer");

    expect(fixer?.config?.agent?.id).toBe("nightwatch-fixer");
    expect(fixer?.config?.input).toContain("{{nodes.scanner.content}}");
    expect(fixer?.config?.agent?.instructions).toContain(
      "Do not claim that changes were applied"
    );
    expect(fixer?.config?.agent?.instructions).toContain(
      "Never invent test results"
    );
  });
});
