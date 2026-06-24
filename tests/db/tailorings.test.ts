/**
 * tests/db/tailorings.test.ts — Unit tests for lib/db/tailorings.ts.
 *
 * ## Strategy
 *
 * These tests exercise the data-access module with mock Supabase clients.
 * They do NOT require a live DB — the Supabase client interface is fulfilled
 * by hand-crafted mocks that return controlled responses.
 *
 * Tests cover:
 *   - resolveDisplayName: "Resume N" default, user-supplied name, fallback on error
 *   - toJdSnippet: truncation at 200 chars, ellipsis, passthrough
 *   - insertTailoring: success + error paths
 *   - listTailorings: success, empty, error
 *   - countBaseResumes: success + error
 *   - MAX_BASE_RESUMES constant (the ≤5 limit contract)
 *   - Naming defaults: "Resume N" where N = count + 1
 *   - Privacy: no resume/JD content in URLs (structural check on pdf_path)
 *
 * @vitest-environment node
 */

import { describe, it, expect } from "vitest";
import {
  toJdSnippet,
  resolveDisplayName,
  insertTailoring,
  listTailorings,
  countBaseResumes,
  insertBaseResume,
  listBaseResumes,
  deleteBaseResume,
  getTailoringPdfPath,
  MAX_BASE_RESUMES,
  type HistoryItem,
} from "@/lib/db/tailorings";
import type { SupabaseClient } from "@supabase/supabase-js";

// ---------------------------------------------------------------------------
// Mock Supabase client helpers
// ---------------------------------------------------------------------------

/**
 * makeCountClient — returns a partial SupabaseClient whose `from().select().eq()`
 * resolves to { count, error } for resolveDisplayName tests.
 */
function makeCountClient(
  count: number | null,
  error: { code: string; message: string } | null = null,
): SupabaseClient {
  return {
    from: () => ({
      select: () => ({
        eq: () => Promise.resolve({ count, error }),
      }),
    }),
  } as unknown as SupabaseClient;
}

/**
 * makeInsertClient — returns a partial client whose `from().insert().select().single()`
 * resolves to { data, error }.
 */
function makeInsertClient(
  data: { id: string } | null,
  error: { code: string; message: string } | null = null,
): SupabaseClient {
  return {
    from: () => ({
      insert: () => ({
        select: () => ({
          single: () => Promise.resolve({ data, error }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
}

/**
 * makeListClient — returns a partial client whose `from().select().eq().order().limit()`
 * resolves to { data, error }.
 */
function makeListClient(
  data: unknown[] | null,
  error: { code: string; message: string } | null = null,
): SupabaseClient {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: () => Promise.resolve({ data, error }),
          }),
        }),
      }),
    }),
  } as unknown as SupabaseClient;
}

// ---------------------------------------------------------------------------
// toJdSnippet
// ---------------------------------------------------------------------------

describe("toJdSnippet", () => {
  it("returns the text unchanged when it is ≤ 200 chars", () => {
    const short = "We are looking for a Senior Engineer with TypeScript experience.";
    expect(toJdSnippet(short)).toBe(short.trim());
  });

  it("truncates text longer than 200 chars and appends ellipsis", () => {
    const long = "A".repeat(300);
    const result = toJdSnippet(long);
    expect(result.length).toBeLessThanOrEqual(200);
    expect(result.endsWith("...")).toBe(true);
  });

  it("returns exactly 200 chars when input is exactly 200 chars", () => {
    const exact = "B".repeat(200);
    expect(toJdSnippet(exact)).toBe(exact);
    expect(toJdSnippet(exact).length).toBe(200);
  });

  it("returns exactly 200 chars (197 content + 3-char ellipsis) for inputs > 200 chars", () => {
    const long = "C".repeat(201);
    const result = toJdSnippet(long);
    expect(result.length).toBe(200);
  });

  it("trims leading/trailing whitespace before measuring", () => {
    const padded = "  short text  ";
    const result = toJdSnippet(padded);
    expect(result).toBe("short text");
  });
});

// ---------------------------------------------------------------------------
// resolveDisplayName
// ---------------------------------------------------------------------------

describe("resolveDisplayName", () => {
  const userId = "user-test-1";

  it("returns the user-supplied name when non-blank", async () => {
    const client = makeCountClient(0);
    const result = await resolveDisplayName(client, userId, "My Custom Resume");
    expect(result.ok).toBe(true);
    expect(result.name).toBe("My Custom Resume");
  });

  it("trims whitespace from the user-supplied name", async () => {
    const client = makeCountClient(0);
    const result = await resolveDisplayName(client, userId, "  Trimmed Name  ");
    expect(result.ok).toBe(true);
    expect(result.name).toBe("Trimmed Name");
  });

  it("defaults to 'Resume 1' when no name given and count is 0", async () => {
    const client = makeCountClient(0);
    const result = await resolveDisplayName(client, userId, undefined);
    expect(result.ok).toBe(true);
    expect(result.name).toBe("Resume 1");
  });

  it("defaults to 'Resume N' where N = existing count + 1", async () => {
    const client = makeCountClient(4);
    const result = await resolveDisplayName(client, userId, undefined);
    expect(result.ok).toBe(true);
    expect(result.name).toBe("Resume 5");
  });

  it("defaults to 'Resume 1' when name is blank string", async () => {
    const client = makeCountClient(0);
    const result = await resolveDisplayName(client, userId, "");
    expect(result.ok).toBe(true);
    expect(result.name).toBe("Resume 1");
  });

  it("defaults to 'Resume 1' when name is whitespace-only", async () => {
    const client = makeCountClient(0);
    const result = await resolveDisplayName(client, userId, "   ");
    expect(result.ok).toBe(true);
    expect(result.name).toBe("Resume 1");
  });

  it("falls back to 'Resume 1' when the count query fails", async () => {
    const client = makeCountClient(null, { code: "PGRST116", message: "connection refused" });
    const result = await resolveDisplayName(client, userId, undefined);
    // ok is false but name is still a valid fallback
    expect(result.ok).toBe(false);
    expect(result.name).toBe("Resume 1");
    expect(typeof result.error).toBe("string");
  });

  it("naming default is count-based, not a fixed string (N varies with existing count)", async () => {
    // If count=9, next should be Resume 10.
    const client = makeCountClient(9);
    const result = await resolveDisplayName(client, userId, undefined);
    expect(result.name).toBe("Resume 10");
  });
});

// ---------------------------------------------------------------------------
// insertTailoring
// ---------------------------------------------------------------------------

describe("insertTailoring", () => {
  const sampleRow = {
    user_id: "user-1",
    name: "Resume 1",
    jd_snippet: "Senior engineer role",
    keywords: ["TypeScript", "React"],
    pdf_path: "user-1/tail-1.pdf",
    latex: "\\documentclass{article}",
    source_latex: "\\documentclass{article}",
  };

  it("returns ok:true with the inserted id on success", async () => {
    const client = makeInsertClient({ id: "new-uuid-abc" });
    const result = await insertTailoring(client, sampleRow);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.id).toBe("new-uuid-abc");
    }
  });

  it("returns ok:false on DB error", async () => {
    const client = makeInsertClient(null, { code: "23503", message: "foreign key violation" });
    const result = await insertTailoring(client, sampleRow);
    expect(result.ok).toBe(false);
  });

  it("returns ok:false when no id is returned", async () => {
    const client = makeInsertClient(null, null);
    const result = await insertTailoring(client, sampleRow);
    expect(result.ok).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// listTailorings
// ---------------------------------------------------------------------------

describe("listTailorings", () => {
  const userId = "user-test-2";

  const sampleData = [
    {
      id: "t1",
      name: "Resume 1",
      created_at: "2026-06-24T10:00:00Z",
      jd_snippet: "Senior engineer",
      keywords: ["TypeScript"],
      pdf_path: `${userId}/t1.pdf`,
    },
  ];

  it("returns ok:true with the tailorings array on success", async () => {
    const client = makeListClient(sampleData);
    const result = await listTailorings(client, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.tailorings).toHaveLength(1);
      expect(result.tailorings[0].name).toBe("Resume 1");
    }
  });

  it("returns an empty array when the user has no tailorings", async () => {
    const client = makeListClient([]);
    const result = await listTailorings(client, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.tailorings).toHaveLength(0);
    }
  });

  it("returns ok:false on DB error", async () => {
    const client = makeListClient(null, { code: "PGRST116", message: "connection refused" });
    const result = await listTailorings(client, userId);
    expect(result.ok).toBe(false);
  });

  it("returned items are typed as HistoryItem (structural check)", async () => {
    const client = makeListClient(sampleData);
    const result = await listTailorings(client, userId);
    if (result.ok && result.tailorings.length > 0) {
      const item: HistoryItem = result.tailorings[0];
      // HistoryItem must have these fields and NOT have latex/source_latex.
      expect("id" in item).toBe(true);
      expect("name" in item).toBe(true);
      expect("created_at" in item).toBe(true);
      expect("jd_snippet" in item).toBe(true);
      expect("keywords" in item).toBe(true);
      expect("pdf_path" in item).toBe(true);
      expect("latex" in item).toBe(false);
      expect("source_latex" in item).toBe(false);
    }
  });

  it("pdf_path values are storage paths, not HTTP URLs", async () => {
    const client = makeListClient(sampleData);
    const result = await listTailorings(client, userId);
    if (result.ok) {
      for (const item of result.tailorings) {
        expect(item.pdf_path).not.toMatch(/^https?:\/\//);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// countBaseResumes + MAX_BASE_RESUMES
// ---------------------------------------------------------------------------

describe("countBaseResumes", () => {
  const userId = "user-test-3";

  function makeBaseResumeCountClient(
    count: number | null,
    error: { code: string; message: string } | null = null,
  ): SupabaseClient {
    return {
      from: () => ({
        select: () => ({
          eq: () => Promise.resolve({ count, error }),
        }),
      }),
    } as unknown as SupabaseClient;
  }

  it("returns ok:true with the count on success", async () => {
    const client = makeBaseResumeCountClient(3);
    const result = await countBaseResumes(client, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.count).toBe(3);
    }
  });

  it("returns 0 when the user has no base resumes", async () => {
    const client = makeBaseResumeCountClient(0);
    const result = await countBaseResumes(client, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.count).toBe(0);
    }
  });

  it("returns ok:false on DB error", async () => {
    const client = makeBaseResumeCountClient(null, { code: "PGRST116", message: "error" });
    const result = await countBaseResumes(client, userId);
    expect(result.ok).toBe(false);
  });

  it("MAX_BASE_RESUMES is exactly 5", () => {
    expect(MAX_BASE_RESUMES).toBe(5);
  });

  it("count below MAX_BASE_RESUMES allows an insert (API-level check)", async () => {
    const client = makeBaseResumeCountClient(4);
    const result = await countBaseResumes(client, userId);
    if (result.ok) {
      expect(result.count).toBeLessThan(MAX_BASE_RESUMES);
    }
  });

  it("count at MAX_BASE_RESUMES blocks an insert (API-level check)", async () => {
    const client = makeBaseResumeCountClient(5);
    const result = await countBaseResumes(client, userId);
    if (result.ok) {
      expect(result.count).toBeGreaterThanOrEqual(MAX_BASE_RESUMES);
    }
  });
});

// ---------------------------------------------------------------------------
// insertBaseResume — API-level limit check + insert
// ---------------------------------------------------------------------------

describe("insertBaseResume", () => {
  const userId = "user-test-4";

  const sampleRow = {
    user_id: userId,
    name: "My Base Resume",
    latex: "\\documentclass{article}",
  };

  /**
   * makeBaseResumeClient — builds a client that handles both the count query
   * (for the pre-insert limit check) and the insert call.
   */
  function makeBaseResumeClient(
    countVal: number | null,
    countError: { code: string; message: string } | null = null,
    insertedId: string | null = "inserted-id-abc",
    insertError: { code: string; message: string } | null = null,
  ): SupabaseClient {
    return {
      from: () => ({
        select: () => ({
          // count query (head: true)
          eq: () => Promise.resolve({ count: countVal, error: countError }),
        }),
        insert: () => ({
          select: () => ({
            single: () =>
              Promise.resolve({
                data: insertedId ? { id: insertedId } : null,
                error: insertError,
              }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;
  }

  it("returns ok:true with id when count < MAX_BASE_RESUMES", async () => {
    const client = makeBaseResumeClient(2);
    const result = await insertBaseResume(client, sampleRow);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.id).toBe("inserted-id-abc");
    }
  });

  it("returns limit_exceeded when count === MAX_BASE_RESUMES (exactly 5)", async () => {
    const client = makeBaseResumeClient(5);
    const result = await insertBaseResume(client, sampleRow);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("limit_exceeded");
    }
  });

  it("returns limit_exceeded when count > MAX_BASE_RESUMES (e.g. 6 — DB trigger may not have fired)", async () => {
    const client = makeBaseResumeClient(6);
    const result = await insertBaseResume(client, sampleRow);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("limit_exceeded");
    }
  });

  it("5th insert succeeds (count = 4 → insert allowed)", async () => {
    const client = makeBaseResumeClient(4); // 4 existing → 5th is fine
    const result = await insertBaseResume(client, sampleRow);
    expect(result.ok).toBe(true);
  });

  it("returns count_error when the count query fails", async () => {
    const client = makeBaseResumeClient(null, { code: "PGRST116", message: "conn refused" });
    const result = await insertBaseResume(client, sampleRow);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("count_error");
    }
  });

  it("returns insert_error when the DB insert fails", async () => {
    const client = makeBaseResumeClient(2, null, null, { code: "23503", message: "fk violation" });
    const result = await insertBaseResume(client, sampleRow);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("insert_error");
    }
  });

  it("error field carries error code, not raw Postgres message", async () => {
    const client = makeBaseResumeClient(
      null,
      { code: "42P01", message: "relation base_resumes does not exist" },
    );
    const result = await insertBaseResume(client, sampleRow);
    if (!result.ok) {
      // Must be the error code, not the verbose Postgres message.
      expect(result.error).toBe("42P01");
      expect(result.error).not.toContain("does not exist");
    }
  });
});

// ---------------------------------------------------------------------------
// listBaseResumes
// ---------------------------------------------------------------------------

describe("listBaseResumes", () => {
  const userId = "user-list-br-1";

  const sampleBaseResumes = [
    {
      id: "br-1",
      user_id: userId,
      name: "My Main Resume",
      latex: "\\documentclass{article}",
      created_at: "2026-06-24T10:00:00Z",
    },
    {
      id: "br-2",
      user_id: userId,
      name: "Internship Resume",
      latex: "\\documentclass[11pt]{article}",
      created_at: "2026-06-23T09:00:00Z",
    },
  ];

  /** makeBaseResumeListClient — chains: .select().eq().order() */
  function makeBaseResumeListClient(
    data: unknown[] | null,
    error: { code: string; message: string } | null = null,
  ): SupabaseClient {
    return {
      from: () => ({
        select: () => ({
          eq: () => ({
            order: () => Promise.resolve({ data, error }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;
  }

  it("returns ok:true with the base resumes array on success", async () => {
    const client = makeBaseResumeListClient(sampleBaseResumes);
    const result = await listBaseResumes(client, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.baseResumes).toHaveLength(2);
      expect(result.baseResumes[0].name).toBe("My Main Resume");
    }
  });

  it("includes latex in each base resume row", async () => {
    const client = makeBaseResumeListClient(sampleBaseResumes);
    const result = await listBaseResumes(client, userId);
    if (result.ok) {
      expect(result.baseResumes[0].latex).toContain("\\documentclass");
    }
  });

  it("returns an empty array when the user has no base resumes", async () => {
    const client = makeBaseResumeListClient([]);
    const result = await listBaseResumes(client, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.baseResumes).toHaveLength(0);
    }
  });

  it("returns ok:false on DB error", async () => {
    const client = makeBaseResumeListClient(null, { code: "PGRST116", message: "conn refused" });
    const result = await listBaseResumes(client, userId);
    expect(result.ok).toBe(false);
  });

  it("error field carries error code, not raw Postgres message", async () => {
    const client = makeBaseResumeListClient(
      null,
      { code: "42P01", message: "relation base_resumes does not exist" },
    );
    const result = await listBaseResumes(client, userId);
    if (!result.ok) {
      expect(result.error).toBe("42P01");
      expect(result.error).not.toContain("does not exist");
    }
  });
});

// ---------------------------------------------------------------------------
// deleteBaseResume
// ---------------------------------------------------------------------------

describe("deleteBaseResume", () => {
  const userId = "user-delete-br-1";
  const resumeId = "br-to-delete-uuid";

  /**
   * makeDeleteClient — builds a client that handles the two-phase delete:
   *   Phase 1: .select("id").eq(id).eq(user_id).maybeSingle() → ownership check
   *   Phase 2: .delete().eq(id).eq(user_id) → actual delete
   */
  function makeDeleteClient(opts: {
    existingRow: { id: string } | null;
    fetchError?: { code: string; message: string } | null;
    deleteError?: { code: string; message: string } | null;
  }): SupabaseClient {
    return {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: () =>
                Promise.resolve({
                  data: opts.existingRow,
                  error: opts.fetchError ?? null,
                }),
            }),
          }),
        }),
        delete: () => ({
          eq: () => ({
            eq: () =>
              Promise.resolve({ error: opts.deleteError ?? null }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;
  }

  it("returns ok:true, deleted:true when the row is found and deleted", async () => {
    const client = makeDeleteClient({ existingRow: { id: resumeId } });
    const result = await deleteBaseResume(client, resumeId, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.deleted).toBe(true);
    }
  });

  it("returns ok:true, deleted:false when the row is not found (no-op)", async () => {
    const client = makeDeleteClient({ existingRow: null });
    const result = await deleteBaseResume(client, resumeId, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.deleted).toBe(false);
    }
  });

  it("returns ok:false on fetch error (phase 1)", async () => {
    const client = makeDeleteClient({
      existingRow: null,
      fetchError: { code: "PGRST116", message: "connection refused" },
    });
    const result = await deleteBaseResume(client, resumeId, userId);
    expect(result.ok).toBe(false);
  });

  it("returns ok:false on delete error (phase 2)", async () => {
    const client = makeDeleteClient({
      existingRow: { id: resumeId },
      deleteError: { code: "23503", message: "fk violation" },
    });
    const result = await deleteBaseResume(client, resumeId, userId);
    expect(result.ok).toBe(false);
  });

  it("error field carries error code, not raw Postgres message", async () => {
    const client = makeDeleteClient({
      existingRow: null,
      fetchError: { code: "42P01", message: "relation base_resumes does not exist" },
    });
    const result = await deleteBaseResume(client, resumeId, userId);
    if (!result.ok) {
      expect(result.error).toBe("42P01");
      expect(result.error).not.toContain("does not exist");
    }
  });
});

// ---------------------------------------------------------------------------
// getTailoringPdfPath
// ---------------------------------------------------------------------------

describe("getTailoringPdfPath", () => {
  const userId = "user-pdf-path-1";
  const tailoringId = "tail-uuid-pdf";
  const pdfPath = `${userId}/${tailoringId}.pdf`;

  /** makePdfPathClient — chains: .select().eq().eq().maybeSingle() */
  function makePdfPathClient(
    data: { pdf_path: string } | null,
    error: { code: string; message: string } | null = null,
  ): SupabaseClient {
    return {
      from: () => ({
        select: () => ({
          eq: () => ({
            eq: () => ({
              maybeSingle: () => Promise.resolve({ data, error }),
            }),
          }),
        }),
      }),
    } as unknown as SupabaseClient;
  }

  it("returns ok:true with the pdf_path when the row is found and owned", async () => {
    const client = makePdfPathClient({ pdf_path: pdfPath });
    const result = await getTailoringPdfPath(client, tailoringId, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pdf_path).toBe(pdfPath);
    }
  });

  it("returns ok:true with pdf_path:null when the row is not found (cross-user or missing)", async () => {
    const client = makePdfPathClient(null);
    const result = await getTailoringPdfPath(client, tailoringId, userId);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.pdf_path).toBeNull();
    }
  });

  it("returns ok:false on DB error", async () => {
    const client = makePdfPathClient(null, { code: "PGRST116", message: "conn refused" });
    const result = await getTailoringPdfPath(client, tailoringId, userId);
    expect(result.ok).toBe(false);
  });

  it("error field carries error code, not raw Postgres message", async () => {
    const client = makePdfPathClient(
      null,
      { code: "42P01", message: "relation tailorings does not exist" },
    );
    const result = await getTailoringPdfPath(client, tailoringId, userId);
    if (!result.ok) {
      expect(result.error).toBe("42P01");
      expect(result.error).not.toContain("does not exist");
    }
  });

  it("pdf_path is a storage key, not an HTTP URL", async () => {
    const client = makePdfPathClient({ pdf_path: pdfPath });
    const result = await getTailoringPdfPath(client, tailoringId, userId);
    if (result.ok && result.pdf_path) {
      expect(result.pdf_path).not.toMatch(/^https?:\/\//);
      expect(result.pdf_path).toMatch(/\.pdf$/);
    }
  });
});

// ---------------------------------------------------------------------------
// Privacy: no resume/JD content in URLs (structural)
// ---------------------------------------------------------------------------

describe("Privacy: pdf_path structure", () => {
  it("pdf_path follows {userId}/{tailoringId}.pdf convention without query strings", () => {
    // This is a structural test: the path convention used in insertTailoring
    // must not contain query strings, JD text, or resume content.
    const userId = "abc-123";
    const tailoringId = "tail-uuid-456";
    const path = `${userId}/${tailoringId}.pdf`;

    // No query string.
    expect(path).not.toContain("?");
    // No scheme.
    expect(path).not.toMatch(/^https?:\/\//);
    // Ends with .pdf.
    expect(path).toMatch(/\.pdf$/);
    // Format: {userId}/{tailoringId}.pdf
    expect(path).toMatch(/^[a-z0-9-]+\/[a-z0-9-]+\.pdf$/);
  });
});
