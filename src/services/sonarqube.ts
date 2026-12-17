const SONAR_URL = "https://sonarcloud.io";
const PROJECT_KEY = "Vikas-tiwari-dot_NIGHTWATCH-AI";

export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  line?: number;
  message: string;
}

interface SonarIssuesResponse {
  total: number;
  issues: SonarIssue[];
}

export async function fetchSonarIssues(): Promise<SonarIssuesResponse> {
  const token = process.env.SONAR_TOKEN;

  if (!token) {
    throw new Error("SONAR_TOKEN is not configured.");
  }

  const credentials = Buffer.from(`${token}:`).toString("base64");

  const params = new URLSearchParams({
    componentKeys: PROJECT_KEY,
    resolved: "false",
    ps: "100"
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

  return (await response.json()) as SonarIssuesResponse;
}
