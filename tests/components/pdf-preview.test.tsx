/**
 * tests/components/pdf-preview.test.tsx
 *
 * Component tests for PdfViewer, KeywordList, and the downloadPdf helper.
 *
 * Strategy:
 *   - PdfViewer is tested directly (not via the PdfPreviewDynamic wrapper) because
 *     dynamic() is a Next.js runtime feature that Vitest/jsdom doesn't simulate.
 *   - react-pdf's Document and Page are mocked so tests don't need a real pdf.js
 *     worker or Canvas (neither is available in jsdom).
 *   - A fixture base64 string ("%PDF-1.4 ..." in base64) stands in for a real PDF.
 *   - Error state is triggered by setting mockDocumentState.shouldError = true,
 *     which causes the mock Document to call onLoadError.
 *
 * @vitest-environment jsdom
 */

import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, act } from "@testing-library/react";

// ---------------------------------------------------------------------------
// Fixture base64 PDF
// ---------------------------------------------------------------------------

const FIXTURE_PDF_BASE64 = btoa("%PDF-1.4 fake pdf content for testing");
const FIXTURE_DATA_URI = `data:application/pdf;base64,${FIXTURE_PDF_BASE64}`;

// ---------------------------------------------------------------------------
// Mock react-pdf
//
// Provides stub Document and Page components plus a pdfjs singleton so that
// the GlobalWorkerOptions.workerSrc assignment in PdfViewer.tsx doesn't throw.
// ---------------------------------------------------------------------------

const mockDocumentState = {
  shouldError: false,
  numPages: 1,
};

vi.mock("react-pdf", () => {
  const pdfjsStub = {
    GlobalWorkerOptions: { workerSrc: "" },
    version: "5.4.296",
  };

  function Document({
    onLoadSuccess,
    onLoadError,
    error,
    children,
  }: {
    onLoadSuccess?: (data: { numPages: number }) => void;
    onLoadError?: (err: Error) => void;
    loading?: React.ReactNode;
    error?: React.ReactNode;
    children?: React.ReactNode;
    file?: string;
    "aria-label"?: string;
  }) {
    React.useEffect(() => {
      if (mockDocumentState.shouldError) {
        onLoadError?.(new Error("Mocked load error"));
      } else {
        onLoadSuccess?.({ numPages: mockDocumentState.numPages });
      }
    // intentional: only run on mount — callbacks are stable refs in PdfViewer
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    if (mockDocumentState.shouldError) {
      return React.createElement(
        "div",
        { "data-testid": "pdf-error-slot" },
        error ?? null,
      );
    }

    return React.createElement(
      "div",
      { "data-testid": "pdf-document" },
      children,
    );
  }

  function Page({
    pageNumber,
  }: {
    pageNumber: number;
    width?: number;
    renderTextLayer?: boolean;
    renderAnnotationLayer?: boolean;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- style prop from react-pdf
    style?: any;
  }) {
    return React.createElement(
      "div",
      { "data-testid": `pdf-page-${pageNumber}` },
      `Page ${pageNumber}`,
    );
  }

  return { Document, Page, pdfjs: pdfjsStub };
});

// Import CSS files are no-ops in test (vitest handles them via moduleNameMapper
// or ignores them; they don't cause errors with the React plugin).
vi.mock("react-pdf/dist/Page/AnnotationLayer.css", () => ({}));
vi.mock("react-pdf/dist/Page/TextLayer.css", () => ({}));

// ---------------------------------------------------------------------------
// Import components AFTER mocks are registered
// ---------------------------------------------------------------------------

import { PdfViewer } from "@/components/PdfViewer";
import { KeywordList } from "@/components/KeywordList";
import { downloadPdf } from "@/components/TailorForm";

// ---------------------------------------------------------------------------
// PdfViewer tests
// ---------------------------------------------------------------------------

describe("PdfViewer", () => {
  beforeEach(() => {
    mockDocumentState.shouldError = false;
    mockDocumentState.numPages = 1;
  });

  it("renders the PDF Document when given a valid data URI", async () => {
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });
    expect(screen.getByTestId("pdf-document")).toBeInTheDocument();
  });

  it("renders page 1 by default", async () => {
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });
    expect(screen.getByTestId("pdf-page-1")).toBeInTheDocument();
  });

  it("does not show page navigation for a single-page PDF", async () => {
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });
    expect(
      screen.queryByRole("navigation", { name: /page navigation/i }),
    ).not.toBeInTheDocument();
  });

  it("shows page navigation for a multi-page PDF", async () => {
    mockDocumentState.numPages = 3;
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });
    expect(
      screen.getByRole("navigation", { name: /page navigation/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
  });

  it("navigates to next page when Next button is clicked", async () => {
    mockDocumentState.numPages = 3;
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });

    const nextBtn = screen.getByRole("button", { name: /next page/i });
    await act(async () => {
      fireEvent.click(nextBtn);
    });

    expect(screen.getByText("2 of 3")).toBeInTheDocument();
    expect(screen.getByTestId("pdf-page-2")).toBeInTheDocument();
  });

  it("prev button is disabled on the first page", async () => {
    mockDocumentState.numPages = 3;
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });
    const prevBtn = screen.getByRole("button", { name: /previous page/i });
    expect(prevBtn).toBeDisabled();
  });

  it("next button is disabled on the last page", async () => {
    mockDocumentState.numPages = 2;
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });

    // Navigate to last page
    const nextBtn = screen.getByRole("button", { name: /next page/i });
    await act(async () => {
      fireEvent.click(nextBtn);
    });

    expect(nextBtn).toBeDisabled();
  });

  it("renders an error message when pdf.js fails to load", async () => {
    mockDocumentState.shouldError = true;
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });
    // onLoadError fires → component sets renderError state → shows alert
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("error alert contains a readable message (not a raw trace)", async () => {
    mockDocumentState.shouldError = true;
    await act(async () => {
      render(<PdfViewer dataUri={FIXTURE_DATA_URI} />);
    });
    const alert = screen.getByRole("alert");
    // Should mention the PDF and not expose internal error class names.
    expect(alert.textContent).toMatch(/could not load|download/i);
    expect(alert.textContent).not.toContain("TypeError");
    expect(alert.textContent).not.toContain("Error:");
  });
});

// ---------------------------------------------------------------------------
// KeywordList tests
// ---------------------------------------------------------------------------

describe("KeywordList", () => {
  it("renders a badge for each keyword", () => {
    const keywords = ["TypeScript", "React", "Distributed Systems"];
    render(<KeywordList keywords={keywords} />);
    for (const kw of keywords) {
      expect(screen.getByText(kw)).toBeInTheDocument();
    }
  });

  it("renders as a list with one item per keyword", () => {
    const keywords = ["TypeScript", "Node.js"];
    render(<KeywordList keywords={keywords} />);
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(2);
  });

  it("shows empty message when keywords array is empty", () => {
    render(<KeywordList keywords={[]} />);
    expect(screen.getByText(/no keywords extracted/i)).toBeInTheDocument();
  });

  it("associates the list with its heading via aria-labelledby", () => {
    render(
      <>
        <h2 id="kw-heading">Keywords</h2>
        <KeywordList keywords={["TypeScript"]} labelledById="kw-heading" />
      </>,
    );
    const list = screen.getByRole("list");
    expect(list).toHaveAttribute("aria-labelledby", "kw-heading");
  });

  it("renders 15 keywords without error", () => {
    const many = Array.from({ length: 15 }, (_, i) => `Skill${i + 1}`);
    render(<KeywordList keywords={many} />);
    expect(screen.getAllByRole("listitem")).toHaveLength(15);
  });
});

// ---------------------------------------------------------------------------
// downloadPdf helper tests
// ---------------------------------------------------------------------------

describe("downloadPdf", () => {
  it("decodes base64 and triggers a download via a temporary anchor", () => {
    const createObjectURL = vi.fn(() => "blob:mock-url");
    const revokeObjectURL = vi.fn();

    // Stub URL methods — structuredClone to avoid affecting the real URL class
    const OriginalURL = global.URL;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- stub assignment
    (global as any).URL = class extends OriginalURL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    };

    const mockClick = vi.fn();
    const originalCreateElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation((tag: string) => {
      const el = originalCreateElement(tag);
      if (tag === "a") {
        el.click = mockClick;
      }
      return el;
    });

    const appendSpy = vi.spyOn(document.body, "appendChild").mockImplementation((node) => node);
    const removeSpy = vi.spyOn(document.body, "removeChild").mockImplementation((node) => node);

    downloadPdf(FIXTURE_PDF_BASE64, "my-resume.pdf");

    expect(createObjectURL).toHaveBeenCalledOnce();
    expect(mockClick).toHaveBeenCalledOnce();
    expect(appendSpy).toHaveBeenCalledOnce();
    expect(removeSpy).toHaveBeenCalledOnce();

    vi.restoreAllMocks();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- restore
    (global as any).URL = OriginalURL;
  });
});
