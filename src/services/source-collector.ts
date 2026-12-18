import { readFile, readdir } from "node:fs/promises";

export async function collectSourceFiles(
  directory = "src"
): Promise<string> {
  const entries = await readdir(directory, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const fullPath = `${directory}/${entry.name}`;

    if (entry.isDirectory()) {
      files.push(await collectSourceFiles(fullPath));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      const content = await readFile(fullPath, "utf8");
      files.push(`\\n--- FILE: ${fullPath} ---\\n${content}`);
    }
  }

  return files.join("\\n");
}
