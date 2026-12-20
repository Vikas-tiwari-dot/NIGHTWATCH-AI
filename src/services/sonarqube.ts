const SONAR_URL = "https://sonarcloud.io";

export const SONAR_PROJECT_KEY = "Vikas-tiwari-dot_NIGHTWATCH-AI";
export const SONAR_PAGE_SIZE = 100;

/**
 * Hard page limit. Retrieving more than SONAR_PAGE_SIZE * MAX_SONAR_PAGES issues
 * fails loudly instead of analyzing a partial result set.
 */
export const MAX_SONAR_PAGES = 10;

export interface SonarTextRange {
  startLine: number;
  endLine: number;
}

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  line?: number;
  textRange?: SonarTextRange;
  message: string;
}

interface SonarIssuesResponse {
  total: number;
  issues: SonarIssue[];
}

function requireString(
  record: Record<string, unknown>,
  field: string
): string {
  const value = record[field];

  if (typeof value !== "string" || value.length === 0) {
    throw new Error(
      `SonarQube API returned an issue without a valid '${field}' field.`
    );
  }

  return value;
}

function positiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}

/**
 * Keeps only the fields NIGHTWATCH uses. SonarCloud's raw issue objects carry
 * large fields (flows, tags, impacts, ...) that would inflate the model request.
 */
function normalizeIssue(raw: unknown): SonarIssue {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("SonarQube API returned a malformed issue.");
  }

  const record = raw as Record<string, unknown>;

  const issue: SonarIssue = {
    key: requireString(record, "key"),
    rule: requireString(record, "rule"),
    severity: typeof record.severity === "string" ? record.severity : "",
    type: typeof record.type === "string" ? record.type : "",
    component: requireString(record, "component"),
    message: typeof record.message === "string" ? record.message : ""
  };

  if (record.line !== undefined) {
    if (!positiveInteger(record.line)) {
      throw new Error(
        `SonarQube issue ${issue.key} has an invalid line number.`
      );
    }

    issue.line = record.line;
  }

  if (record.textRange !== undefined) {
    const range = record.textRange as Record<string, unknown> | null;

    if (
      typeof range !== "object" ||
      range === null ||
      !positiveInteger(range.startLine) ||
      !positiveInteger(range.endLine) ||
      range.startLine > range.endLine
    ) {
      throw new Error(
        `SonarQube issue ${issue.key} has an invalid text range.`
      );
    }

    issue.textRange = {
      startLine: range.startLine,
      endLine: range.endLine
    };
  }

  return issue;
}

async function fetchIssuePage(
  page: number,
  credentials: string
): Promise<SonarIssuesResponse> {
  const params = new URLSearchParams({
    componentKeys: SONAR_PROJECT_KEY,
    resolved: "false",
    ps: String(SONAR_PAGE_SIZE),
    p: String(page)
  });

  const response = await fetch(
    `${SONAR_URL}/api/issues/search?${params}`,
    {
      headers: {
        Authorization: `Basic ${credentials}`,
        Accept: "application/json"
      }
    }
  );

  if (!response.ok) {
    throw new Error(`SonarQube API failed: HTTP ${response.status}`);
  }

  const body = (await response.json()) as Record<string, unknown> | null;

  if (
    typeof body !== "object" ||
    body === null ||
    typeof body.total !== "number" ||
    !Number.isInteger(body.total) ||
    body.total < 0 ||
    !Array.isArray(body.issues)
  ) {
    throw new Error("SonarQube API returned an unexpected response.");
  }

  return {
    total: body.total,
    issues: body.issues.map(normalizeIssue)
  };
}

/**
 * Retrieves every unresolved issue, page by page. Throws if the complete set
 * cannot be retrieved so that callers never analyze partial results.
 */
export async function fetchSonarIssues(): Promise<SonarIssuesResponse> {
  const token = process.env.SONAR_TOKEN;

  if (!token) {
    throw new Error("SONAR_TOKEN is not configured.");
  }

  const credentials = Buffer.from(`${token}:`).toString("base64");
  const issuesByKey = new Map<string, SonarIssue>();
  let total = 0;
  let firstTotal: number | undefined;

  for (let page = 1; page <= MAX_SONAR_PAGES; page++) {
    const result = await fetchIssuePage(page, credentials);

    firstTotal ??= result.total;

    if (result.total !== firstTotal) {
      throw new Error(
        `SonarQube issue count changed during pagination (${firstTotal} -> ${result.total}); ` +
          "refusing to analyze a possibly inconsistent snapshot. Run again."
      );
    }

    total = result.total;

    for (const issue of result.issues) {
      if (!issuesByKey.has(issue.key)) {
        issuesByKey.set(issue.key, issue);
      }
    }

    if (issuesByKey.size >= total) {
      return {
        total: issuesByKey.size,
        issues: [...issuesByKey.values()]
      };
    }

    if (result.issues.length === 0) {
      throw new Error(
        `SonarQube reported ${total} unresolved issues but returned an empty page ` +
          `after ${issuesByKey.size}; refusing to analyze partial results.`
      );
    }
  }

  throw new Error(
    `SonarQube reported ${total} unresolved issues but only ${issuesByKey.size} ` +
      `could be retrieved within the ${MAX_SONAR_PAGES}-page limit; ` +
      "refusing to analyze partial results."
  );
}
