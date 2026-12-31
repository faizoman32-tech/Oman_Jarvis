import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { jobFilters, searchJobs } from "./index";

test("UAE jobs use no-key feed and preserve source links", async () => {
  assert.deepEqual(jobFilters("check current job availability of typing centre in Dubai"), { keywords: "typing centre", emirate: "dubai" });
  const fetchMock = mock.method(globalThis, "fetch", async (url: URL) => {
    assert.equal(url.hostname, "gulfjobsites.com");
    assert.equal(url.searchParams.get("emirate"), "dubai");
    return new Response(JSON.stringify({ jobs: [{ title: "Typist", employer: "Example", location: "Dubai", posted: "2026-12-30", url: "https://gulfjobsites.com/uae/jobs/example/" }] }));
  });
  try { assert.match(await searchJobs("typist Dubai"), /https:\/\/gulfjobsites.com\/uae\/jobs\/example\//); }
  finally { fetchMock.mock.restore(); }
});
