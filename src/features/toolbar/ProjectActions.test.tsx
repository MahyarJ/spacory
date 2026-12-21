// @vitest-environment jsdom
import { serializePlan } from "@app/io";
import { HISTORY_STORAGE_KEY } from "@app/persistence";
import { createInitialPlan, type Plan, type Wall } from "@app/schema";
import { useApp } from "@app/store";
import { FloorPlan } from "@features/canvas/FloorPlan";
import { buildExportSvg } from "@geometry/exportSvg";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockPopover } from "../../test/mockPopover";
import { uid } from "../../util/uid";
import { ProjectActions } from "./ProjectActions";

const wall = (
  ax: number,
  ay: number,
  bx: number,
  by: number,
  id: string,
): Wall => ({ id, a: { x: ax, y: ay }, b: { x: bx, y: by }, thickness: 10 });

const roomPlan = (): Plan => ({
  ...createInitialPlan(),
  meta: { ...createInitialPlan().meta, name: "My Plan!" },
  walls: [
    wall(0, 0, 400, 0, "w1"),
    wall(400, 0, 400, 300, "w2"),
    wall(400, 300, 0, 300, "w3"),
    wall(0, 300, 0, 0, "w4"),
  ],
  items: [
    {
      id: "door",
      type: "door",
      wallAttach: { wallId: "w1", offset: 100, length: 80 },
      thickness: 10,
      props: { hingeEdge: "start", swingSide: "outside" },
    },
  ],
  roomNames: [{ anchor: { x: 200, y: 150 }, name: "Living room" }],
  labels: [
    {
      id: "terrace",
      position: { x: -300, y: 400 },
      text: "Terrace & 茶室 <🌿>",
    },
  ],
});

/** Captures what `downloadBlob` handed to the anchor it clicks. */
type Download = { filename: string; blob: Blob };

function captureDownloads(): Download[] {
  const downloads: Download[] = [];
  const blobsByUrl = new Map<string, Blob>();
  let nextUrl = 0;

  vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
    const url = `blob:test/${nextUrl++}`;
    blobsByUrl.set(url, obj as Blob);
    return url;
  });
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const blob = blobsByUrl.get(this.href);
    if (blob) downloads.push({ filename: this.download, blob });
  });

  return downloads;
}

/** jsdom's `Blob` has no `text()`, so read it the long way round. */
function readBlobText(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function importJson(container: HTMLElement, file: File) {
  Object.defineProperty(file, "text", { value: () => readBlobText(file) });
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [file] },
  });
}

/** Open the Export menu and return its entries, in rendered order. */
function openExportMenu(): HTMLElement[] {
  fireEvent.click(screen.getByRole("button", { name: "Export" }));
  return screen.getAllByRole("menuitem");
}

function openImageDialog(): HTMLElement {
  openExportMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Image…" }));
  const dialog = screen.getByRole("dialog", { name: "Export image" });
  vi.spyOn(dialog, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 100, 500, 360),
  );
  return dialog;
}

const backdropPoint = { clientX: 40, clientY: 40 };

function pressDialog(
  dialog: HTMLElement,
  point: { clientX: number; clientY: number },
) {
  const event = new MouseEvent("pointerdown", { bubbles: true, ...point });
  Object.defineProperty(event, "isPrimary", { value: true });
  fireEvent(dialog, event);
}

function clickBackdrop(dialog: HTMLElement) {
  pressDialog(dialog, backdropPoint);
  fireEvent.click(dialog, backdropPoint);
}

function previewMarkup(dialog: HTMLElement): string {
  const image = within(dialog).getByRole("img", { name: "Floor plan preview" });
  return decodeURIComponent(image.getAttribute("src")!.split(",")[1]);
}

function mockPngRasterizer() {
  const drawImage =
    vi.fn<
      (
        image: HTMLImageElement,
        x: number,
        y: number,
        width: number,
        height: number,
      ) => void
    >();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    drawImage,
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    (callback, type) => callback(new Blob([], { type })),
  );
  vi.spyOn(HTMLImageElement.prototype, "src", "set").mockImplementation(
    function (this: HTMLImageElement) {
      this.dispatchEvent(new Event("load"));
    },
  );
  return drawImage;
}

class TestClipboardItem {
  constructor(readonly data: Record<string, Promise<Blob>>) {}
}

function mockClipboard(write: (items: TestClipboardItem[]) => Promise<void>) {
  vi.stubGlobal("ClipboardItem", TestClipboardItem);
  vi.stubGlobal("navigator", { clipboard: { write } });
}

// jsdom omits the native modal methods. Model the open state; Escape's cancel
// event is dispatched explicitly in the dialog test.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};

describe("ProjectActions — Export menu", () => {
  let downloads: Download[];

  beforeEach(() => {
    mockPopover();
    downloads = captureDownloads();
    useApp.getState().loadPlan(roomPlan());
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("offers one image entry and downloads JSON directly", async () => {
    render(<ProjectActions />);
    expect(openExportMenu().map((item) => item.textContent)).toEqual([
      "Image…",
      "JSON",
    ]);

    fireEvent.click(screen.getByRole("menuitem", { name: "JSON" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(downloads).toHaveLength(1);
    expect(downloads[0].filename).toBe("My-Plan.json");
    expect(downloads[0].blob.type).toBe("application/json");
    expect(await readBlobText(downloads[0].blob)).toBe(
      serializePlan(useApp.getState().plan),
    );
  });

  it("rejects duplicate wall IDs before replacing the active project", async () => {
    const { plan, projectRevision } = useApp.getState();
    const saved = localStorage.getItem(HISTORY_STORAGE_KEY);
    const invalid = roomPlan();
    invalid.walls[2].id = invalid.walls[0].id;
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    const { container } = render(<ProjectActions />);
    importJson(
      container,
      new File([serializePlan(invalid)], "duplicates.json"),
    );
    await waitFor(() =>
      expect(alert).toHaveBeenCalledWith(
        expect.stringContaining('Duplicate wall ID "w1"'),
      ),
    );
    expect(useApp.getState().plan).toBe(plan);
    expect(useApp.getState().projectRevision).toBe(projectRevision);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(saved);
  });

  it("round-trips drawn and split walls with their attachments after generated ID collisions", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.5);
    const plan = roomPlan();
    const hostId = uid("wall");
    plan.walls[0].id = hostId;
    plan.items[0].wallAttach = { wallId: hostId, offset: 250, length: 80 };
    plan.fixtures = [
      {
        id: "basin",
        type: "sink",
        wallAttach: { wallId: "w3", offset: 235, length: 60 },
        side: 1,
        depth: 60,
      },
    ];
    try {
      const state = useApp.getState();
      state.loadPlan(plan);
      expect(
        state.addWall({
          a: { x: 200, y: 0 },
          b: { x: 200, y: 300 },
          thickness: 10,
        }),
      ).toMatchObject({ ok: true });
    } finally {
      random.mockRestore();
    }

    const drawn = useApp.getState().plan;
    expect(drawn.walls).toHaveLength(7);
    expect(new Set(drawn.walls.map(({ id }) => id)).size).toBe(7);
    const doorHost = drawn.walls.find(
      ({ id }) => id === drawn.items[0].wallAttach.wallId,
    );
    expect(doorHost).toMatchObject({
      a: { x: 200, y: 0 },
      b: { x: 400, y: 0 },
    });
    expect(drawn.items[0].wallAttach).toMatchObject({ offset: 50, length: 80 });
    const fixture = drawn.fixtures?.[0];
    if (!fixture || !("wallAttach" in fixture))
      throw new Error("Expected a mounted sink");
    const fixtureHost = drawn.walls.find(
      ({ id }) => id === fixture.wallAttach.wallId,
    );
    expect(fixtureHost).toMatchObject({
      a: { x: 200, y: 300 },
      b: { x: 0, y: 300 },
    });
    expect(fixture.wallAttach).toMatchObject({
      offset: 35,
      length: 60,
    });

    const { container } = render(<ProjectActions />);
    openExportMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "JSON" }));
    expect(downloads).toHaveLength(1);
    act(() => useApp.getState().loadPlan(createInitialPlan()));
    const revision = useApp.getState().projectRevision;
    importJson(container, new File([downloads[0].blob], downloads[0].filename));
    await waitFor(() =>
      expect(useApp.getState().projectRevision).toBe(revision + 1),
    );
    expect(useApp.getState().plan).toMatchObject({
      walls: drawn.walls,
      items: drawn.items,
      fixtures: drawn.fixtures,
    });
  });

  it("keeps roving focus and dismisses on Escape or focus leaving the menu", () => {
    render(<ProjectActions />);
    const trigger = screen.getByRole("button", { name: "Export" });
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    const menu = screen.getByRole("menu", { name: "Export" });
    const image = within(menu).getByRole("menuitem", { name: "Image…" });
    const json = within(menu).getByRole("menuitem", { name: "JSON" });

    expect(trigger.getAttribute("aria-controls")).toBe(menu.id);
    expect(document.activeElement).toBe(json);
    expect(json.tabIndex).toBe(0);
    fireEvent.keyDown(json, { key: "ArrowDown" });
    expect(document.activeElement).toBe(image);
    expect(json.tabIndex).toBe(-1);

    fireEvent.keyDown(image, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    act(() => screen.getByRole("button", { name: "Import" }).focus());
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("uses floor-plan as the filename for every export of an untitled plan", async () => {
    useApp.getState().loadPlan(createInitialPlan());
    const plan = useApp.getState().plan;
    mockPngRasterizer();
    render(<ProjectActions />);

    openExportMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "JSON" }));

    const controls = within(openImageDialog());
    fireEvent.click(controls.getByRole("button", { name: "Download SVG" }));
    fireEvent.click(controls.getByRole("button", { name: "Download PNG" }));

    await waitFor(() =>
      expect(downloads.map(({ filename }) => filename)).toEqual([
        "floor-plan.json",
        "floor-plan.svg",
        "floor-plan.png",
      ]),
    );
    expect(await readBlobText(downloads[0].blob)).toBe(serializePlan(plan));
    expect(useApp.getState().plan).toBe(plan);
  });

  it("uses the same outline linework for SVG download and PNG rasterization", async () => {
    const plan = roomPlan();
    useApp.getState().loadPlan({
      ...plan,
      outdoorOutlines: [
        {
          id: "path",
          closed: false,
          points: [
            { x: 80, y: 300 },
            { x: 80, y: 460 },
            { x: 300, y: 460 },
          ],
        },
        {
          id: "terrace-outline",
          closed: true,
          points: [
            { x: 400, y: 300 },
            { x: 600, y: 300 },
            { x: 600, y: 460 },
          ],
        },
      ],
    });
    const drawImage = mockPngRasterizer();
    render(<ProjectActions />);
    const controls = within(openImageDialog());
    fireEvent.click(controls.getByRole("button", { name: "Download SVG" }));
    fireEvent.click(controls.getByRole("button", { name: "Download PNG" }));

    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1].blob.type).toBe("image/png");
    expect(drawImage).toHaveBeenCalledOnce();
    const [downloadedSvg, rasterSource] = vi.mocked(URL.createObjectURL).mock
      .calls;
    const markup = await readBlobText(downloadedSvg[0] as Blob);
    expect(await readBlobText(rasterSource[0] as Blob)).toBe(markup);
    expect(markup.indexOf('data-layer="outlines"')).toBeLessThan(
      markup.indexOf('data-layer="walls"'),
    );
    expect(markup).toContain('<polyline points="80,300 80,460 300,460"');
    expect(markup).toContain('<polygon points="400,300 600,300 600,460"');
  });

  it("exports transparent fixture symbols over the cabinet's dashed upper mark in SVG and PNG", async () => {
    useApp.getState().loadPlan({
      ...createInitialPlan(),
      cabinets: [
        {
          id: "counter",
          a: { x: 10, y: 120 },
          b: { x: 210, y: 120 },
          depth: 60,
          side: -1,
          upperCabinets: true,
        },
      ],
      fixtures: [
        {
          id: "sink",
          type: "sink",
          back: { x: 55, y: 120 },
          angle: Math.PI,
          width: 60,
          depth: 60,
        },
        {
          id: "hob",
          type: "hob",
          back: { x: 155, y: 116 },
          angle: Math.PI,
          width: 60,
          depth: 52,
        },
        {
          id: "toilet",
          type: "toilet",
          back: { x: 310, y: 70 },
          angle: 0,
          width: 40,
          depth: 70,
        },
        {
          id: "open-shower",
          type: "shower",
          back: { x: 390, y: 70 },
          angle: 0,
          width: 90,
          depth: 90,
        },
        {
          id: "enclosed-shower",
          type: "shower",
          enclosure: true,
          back: { x: 390, y: 180 },
          angle: 0,
          width: 90,
          depth: 90,
        },
        {
          id: "electrical",
          type: "electrical",
          back: { x: 500, y: 70 },
          angle: 0,
          width: 60,
          depth: 60,
        },
      ],
    });
    const drawImage = mockPngRasterizer();
    render(<ProjectActions />);
    const controls = within(openImageDialog());
    fireEvent.click(controls.getByRole("button", { name: "Download SVG" }));
    fireEvent.click(controls.getByRole("button", { name: "Download PNG" }));
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1].blob.type).toBe("image/png");
    expect(drawImage).toHaveBeenCalledOnce();
    const [downloadedSvg, rasterSource] = vi.mocked(URL.createObjectURL).mock
      .calls;
    const markup = await readBlobText(downloadedSvg[0] as Blob);
    expect(await readBlobText(rasterSource[0] as Blob)).toBe(markup);
    expect(markup).toContain('<polygon points="10,120 210,120 210,60 10,60"');
    expect(markup).toContain('points="10,90 210,90" stroke-dasharray="6 4"');
    const svg = new DOMParser().parseFromString(
      markup,
      "image/svg+xml",
    ).documentElement;
    for (const [type, selector] of [
      ["sink", "rect, circle, path"],
      ["hob", "circle"],
      ["toilet", "rect, ellipse, path"],
      ["electrical", "rect, path"],
    ]) {
      const fixture = svg.querySelector(`[data-fixture="${type}"]`);
      expect(fixture?.getAttribute("fill")).toBe("none");
      expect(fixture?.querySelectorAll(selector).length).toBeGreaterThan(1);
      expect(fixture?.querySelector('[fill]:not([fill="none"])')).toBeNull();
    }
    expect(
      svg.querySelector('[data-fixture="hob"]')?.querySelectorAll("circle"),
    ).toHaveLength(4);
    const [open, enclosed] = svg.querySelectorAll('[data-fixture="shower"]');
    expect(Array.from(open.children, (shape) => shape.localName)).toEqual([
      "path",
    ]);
    expect(Array.from(enclosed.children, (shape) => shape.localName)).toEqual([
      "rect",
      "path",
    ]);
    expect(open.getAttribute("fill")).toBe("none");
    expect(enclosed.getAttribute("fill")).toBe("none");
    expect(enclosed?.querySelector("rect")?.getAttribute("height")).toBe("90");
    expect(open?.querySelector("path")?.getAttribute("d")).toBe(
      enclosed?.querySelector("path")?.getAttribute("d"),
    );
    const [x, y, width, height] = svg
      .getAttribute("viewBox")!
      .split(" ")
      .map(Number);
    expect(x + width).toBeGreaterThan(530);
    expect(y + height).toBeGreaterThan(160);
  });

  it("preserves the stair footprint, treads and reversed arrow in SVG and PNG", async () => {
    useApp.getState().loadPlan({
      ...createInitialPlan(),
      stairs: [
        {
          id: "flight",
          a: { x: 0, y: 0 },
          b: { x: 200, y: 0 },
          width: 80,
          treadCount: 4,
          upTo: "a",
        },
      ],
    });
    const drawImage = mockPngRasterizer();
    render(<ProjectActions />);
    const dialog = openImageDialog();
    const controls = within(dialog);
    fireEvent.click(controls.getByRole("button", { name: "Download SVG" }));
    fireEvent.click(controls.getByRole("button", { name: "Download PNG" }));
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1].blob.type).toBe("image/png");
    const [downloadedSvg, rasterSource] = vi.mocked(URL.createObjectURL).mock
      .calls;
    const markup = await readBlobText(downloadedSvg[0] as Blob);
    expect(await readBlobText(rasterSource[0] as Blob)).toBe(markup);
    expect(previewMarkup(dialog)).toBe(markup);
    expect(drawImage).toHaveBeenCalledOnce();
    const svg = new DOMParser().parseFromString(
      markup,
      "image/svg+xml",
    ).documentElement;
    expect(svg.getAttribute("viewBox")).toBe("-41 -81 282 162");
    const flight = svg.querySelector('[data-layer="stairs"]');
    expect(flight?.querySelector("polygon")?.getAttribute("points")).toBe(
      "0,-40 200,-40 200,40 0,40",
    );
    const treads = flight?.querySelector('[data-stair-part="treads"]');
    expect(treads?.getAttribute("stroke-width")).toBe("1");
    expect(treads?.getAttribute("stroke-opacity")).toBeNull();
    expect(
      Array.from(treads?.querySelectorAll("polyline") ?? [], (line) =>
        line.getAttribute("points"),
      ),
    ).toEqual(["50,-40 50,40", "100,-40 100,40", "150,-40 150,40"]);
    const arrow = flight?.querySelector('[data-stair-part="direction"]');
    expect(arrow?.querySelector("circle")?.getAttribute("cx")).toBe("180");
    expect(
      arrow?.querySelector("polyline:last-child")?.getAttribute("points"),
    ).toBe("40,-10 20,0 40,10");
  });

  it("uses the connected stair landing and complete ascent route in the PNG source", async () => {
    useApp.getState().loadPlan({
      ...createInitialPlan(),
      stairs: [
        {
          id: "return",
          a: { x: 0, y: 0 },
          b: { x: 280, y: 0 },
          width: 80,
          treadCount: 10,
          upTo: "b",
          after: [
            {
              treadCount: 11,
              landing: { turn: 180, side: 1, depth: 100, offset: 120 },
            },
          ],
        },
      ],
    });
    const drawImage = mockPngRasterizer();
    render(<ProjectActions />);
    const dialog = openImageDialog();
    const controls = within(dialog);
    fireEvent.click(controls.getByRole("button", { name: "Download SVG" }));
    fireEvent.click(controls.getByRole("button", { name: "Download PNG" }));
    await waitFor(() => expect(downloads).toHaveLength(2));
    expect(downloads[1].blob.type).toBe("image/png");
    expect(drawImage).toHaveBeenCalledOnce();
    const [downloadedSvg, rasterSource] = vi.mocked(URL.createObjectURL).mock
      .calls;
    const markup = await readBlobText(downloadedSvg[0] as Blob);
    expect(await readBlobText(rasterSource[0] as Blob)).toBe(markup);
    const svg = new DOMParser().parseFromString(
      markup,
      "image/svg+xml",
    ).documentElement;
    expect(
      svg.querySelector('[data-stair-part="joins"]')?.children,
    ).toHaveLength(2);
    expect(
      svg.querySelector('[data-stair-part="treads"]')?.children,
    ).toHaveLength(19);
    expect(
      svg.querySelectorAll('[data-stair-part="direction"] circle'),
    ).toHaveLength(1);
    expect(
      svg
        .querySelector('[data-stair-part="direction"] polyline')
        ?.getAttribute("points"),
    ).toContain("280,0 330,0 330,120 280,120");
  });

  it.each([
    true,
    false,
  ])("disables PNG during preparation and resets after encoding (success: %s)", async (success) => {
    mockPngRasterizer();
    const encode = vi
      .mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementation(() => {});
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    render(<ProjectActions />);
    const dialog = openImageDialog();
    const controls = within(dialog);
    const button = controls.getByRole<HTMLButtonElement>("button", {
      name: "Download PNG",
    });
    const iconWidth = button.querySelector("svg")?.getAttribute("width");

    await act(async () => {
      fireEvent.click(button);
    });
    expect(button.textContent).toBe("PNG");
    expect(
      button.querySelector(".lucide-loader-circle")?.getAttribute("width"),
    ).toBe(iconWidth);
    expect(button.disabled).toBe(true);
    expect(
      controls.getByRole("status", { name: "PNG download" }).textContent,
    ).toBe("Preparing PNG…");
    expect(downloads).toHaveLength(0);
    fireEvent.click(button);
    clickBackdrop(dialog);
    expect(screen.getByRole("dialog")).toBe(dialog);

    const png = new Blob([], { type: "image/png" });
    const [[finishEncoding]] = encode.mock.calls;
    await act(async () => finishEncoding(success ? png : null));

    expect(encode).toHaveBeenCalledOnce();
    expect(button.disabled).toBe(false);
    expect(button.querySelector(".lucide-download")).not.toBeNull();
    expect(alert).not.toHaveBeenCalled();
    if (success) {
      expect(downloads).toEqual([{ filename: "My-Plan.png", blob: png }]);
      expect(controls.getByRole("alert").textContent).toBe("");
    } else {
      expect(downloads).toHaveLength(0);
      expect(controls.getByRole("alert").textContent).toBe(
        "Couldn’t prepare the PNG. Try again or download the SVG.",
      );

      await act(async () => {
        fireEvent.click(button);
      });
      expect(controls.getByRole("alert").textContent).toBe("");
      const [, [finishRetry]] = encode.mock.calls;
      await act(async () => finishRetry(png));
      expect(downloads).toEqual([{ filename: "My-Plan.png", blob: png }]);
    }
  });

  it("keeps PNG preparation active when the export dialog is reopened", async () => {
    mockPngRasterizer();
    const encode = vi
      .mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementation(() => {});
    render(<ProjectActions />);
    const initial = within(openImageDialog());

    await act(async () => {
      fireEvent.click(initial.getByRole("button", { name: "Download PNG" }));
    });
    fireEvent.click(
      initial.getByRole("button", { name: "Close export dialog" }),
    );

    const reopened = openImageDialog();
    const controls = within(reopened);
    const png = controls.getByRole<HTMLButtonElement>("button", {
      name: "Download PNG",
    });
    expect(png.disabled).toBe(true);
    expect(png.querySelector(".lucide-loader-circle")).not.toBeNull();
    expect(
      controls.getByRole("status", { name: "PNG download" }).textContent,
    ).toBe("Preparing PNG…");

    fireEvent.click(png);
    expect(encode).toHaveBeenCalledOnce();
    clickBackdrop(reopened);
    expect(screen.getByRole("dialog")).toBe(reopened);

    const [[finishEncoding]] = encode.mock.calls;
    await act(async () => finishEncoding(new Blob([], { type: "image/png" })));
    expect(downloads).toHaveLength(1);
    expect(png.disabled).toBe(false);
    expect(png.querySelector(".lucide-download")).not.toBeNull();
    expect(
      controls.getByRole("status", { name: "PNG download" }).textContent,
    ).toBe("");

    clickBackdrop(reopened);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps PNG failures inside the export dialog when dismissed during export", async () => {
    mockPngRasterizer();
    const encode = vi
      .mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementation(() => {});
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    render(<ProjectActions />);
    const controls = within(openImageDialog());

    await act(async () => {
      fireEvent.click(controls.getByRole("button", { name: "Download PNG" }));
    });
    fireEvent.click(
      controls.getByRole("button", { name: "Close export dialog" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();

    const [[finishEncoding]] = encode.mock.calls;
    await act(async () => finishEncoding(null));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(downloads).toHaveLength(0);
    expect(alert).not.toHaveBeenCalled();

    const reopened = within(openImageDialog());
    expect(reopened.getByRole("alert").textContent).toBe("");
  });

  it.each([
    { wallLengths: true, roomAreas: true },
    { wallLengths: true, roomAreas: false },
    { wallLengths: false, roomAreas: true },
    { wallLengths: false, roomAreas: false },
  ])("shares the preview SVG with both downloads (lengths $wallLengths, areas $roomAreas)", async ({
    wallLengths,
    roomAreas,
  }) => {
    useApp.getState().loadPlan({
      ...roomPlan(),
      fixtures: [
        {
          id: "sink",
          type: "sink",
          wallAttach: { wallId: "w2", offset: 120, length: 80 },
          side: -1,
          depth: 50,
        },
      ],
    });
    const drawImage = mockPngRasterizer();
    render(<ProjectActions />);
    const dialog = openImageDialog();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(downloads).toHaveLength(0);

    const lengths = within(dialog).getByRole<HTMLInputElement>("checkbox", {
      name: "Wall lengths",
    });
    const areas = within(dialog).getByRole<HTMLInputElement>("checkbox", {
      name: "Room areas",
    });
    expect(lengths.checked).toBe(true);
    expect(areas.checked).toBe(true);
    expect(previewMarkup(dialog)).toBe(
      buildExportSvg(useApp.getState().plan).markup,
    );

    // The label text is part of the touch target.
    if (!wallLengths) fireEvent.click(within(dialog).getByText("Wall lengths"));
    if (!roomAreas) fireEvent.click(within(dialog).getByText("Room areas"));
    expect(lengths.checked).toBe(wallLengths);
    expect(areas.checked).toBe(roomAreas);

    const markup = previewMarkup(dialog);
    const preview = new DOMParser().parseFromString(markup, "image/svg+xml");
    expect(
      preview.querySelectorAll('[data-layer="dimensions"] text'),
    ).toHaveLength(wallLengths ? 4 : 0);
    const roomText = Array.from(
      preview.querySelectorAll('[data-layer="room-areas"] text'),
      (node) => node.textContent,
    );
    expect(roomText).toEqual(
      roomAreas ? ["Living room", "12 m²"] : ["Living room"],
    );
    expect(
      preview.querySelectorAll('[data-layer="walls"] polygon'),
    ).toHaveLength(4);
    expect(preview.querySelector('[data-layer="items"] path')).not.toBeNull();
    expect(
      preview
        .querySelector('[data-layer="fixtures"] [data-fixture="sink"]')
        ?.getAttribute("transform"),
    ).toBe("translate(405 160) rotate(270)");
    expect(
      preview.querySelector('[data-layer="plan-labels"] text')?.textContent,
    ).toBe("Terrace & 茶室 <🌿>");

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Download SVG" }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Download PNG" }),
    );

    await waitFor(() =>
      expect(
        downloads.map(({ filename, blob }) => [filename, blob.type]),
      ).toEqual([
        ["My-Plan.svg", "image/svg+xml;charset=utf-8"],
        ["My-Plan.png", "image/png"],
      ]),
    );
    expect(await readBlobText(downloads[0].blob)).toBe(markup);
    const [pngSource] = vi.mocked(URL.createObjectURL).mock.calls[1];
    expect(await readBlobText(pngSource as Blob)).toBe(markup);
    expect(drawImage).toHaveBeenCalledOnce();
  });

  it.each([
    true,
    false,
  ])("uses the preview PNG and reports the write result (allowed: %s)", async (allowed) => {
    mockPngRasterizer();
    const write = vi.fn(async ([_item]: TestClipboardItem[]) => {
      if (!allowed) throw new DOMException("Denied", "NotAllowedError");
    });
    mockClipboard(write);
    render(<ProjectActions />);
    const dialog = openImageDialog();
    const controls = within(dialog);
    fireEvent.click(controls.getByRole("checkbox", { name: "Wall lengths" }));

    const button = controls.getByRole<HTMLButtonElement>("button", {
      name: "Copy image",
    });
    fireEvent.click(button);

    expect(write).toHaveBeenCalledOnce();
    const [[[item]]] = write.mock.calls;
    await expect(item.data["image/png"]).resolves.toMatchObject({
      type: "image/png",
    });
    const [pngSource] = vi.mocked(URL.createObjectURL).mock.calls[0];
    expect(await readBlobText(pngSource as Blob)).toBe(previewMarkup(dialog));
    await waitFor(() =>
      expect(
        (allowed
          ? controls.getByRole("status", { name: "Image copy" })
          : controls.getByRole("alert")
        ).textContent,
      ).toBe(
        allowed
          ? "Image copied."
          : "Couldn’t copy. Try again or download the PNG.",
      ),
    );
    expect(button.querySelector('[data-visible="true"]')?.textContent).toBe(
      allowed ? "Copied" : "Copy image",
    );
    expect(button.disabled).toBe(false);
    expect(downloads).toHaveLength(0);
  });

  it("shows progress immediately and disables copy until the write settles", async () => {
    vi.useFakeTimers();
    mockPngRasterizer();
    let finishWrite!: () => void;
    const clipboardWrite = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    const write = vi.fn(() => clipboardWrite);
    mockClipboard(write);
    render(<ProjectActions />);
    const dialog = openImageDialog();
    const controls = within(dialog);
    const button = controls.getByRole<HTMLButtonElement>("button", {
      name: "Copy image",
    });
    const visibleContent = () => button.querySelector('[data-visible="true"]');
    const iconWidth = visibleContent()
      ?.querySelector("svg")
      ?.getAttribute("width");
    fireEvent.click(button);
    expect(visibleContent()?.textContent).toBe("Copy image");
    expect(
      visibleContent()
        ?.querySelector(".lucide-loader-circle")
        ?.getAttribute("width"),
    ).toBe(iconWidth);
    expect(
      controls.getByRole("status", { name: "Image copy" }).textContent,
    ).toBe("Copying image…");
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(write).toHaveBeenCalledOnce();
    clickBackdrop(dialog);
    expect(screen.getByRole("dialog")).toBe(dialog);

    await act(async () => finishWrite());
    expect(visibleContent()?.textContent).toBe("Copied");
    expect(visibleContent()?.querySelector(".lucide-check")).not.toBeNull();
    expect(button.disabled).toBe(false);

    act(() => vi.advanceTimersByTime(1999));
    expect(visibleContent()?.textContent).toBe("Copied");
    act(() => vi.advanceTimersByTime(1));
    expect(visibleContent()?.textContent).toBe("Copy image");
    expect(visibleContent()?.querySelector(".lucide-copy")).not.toBeNull();
  });

  it("prevents overlapping clipboard writes when the export dialog is reopened", async () => {
    mockPngRasterizer();
    const encode = vi
      .mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementation(() => {});
    const write = vi.fn(async ([item]: TestClipboardItem[]) => {
      await item.data["image/png"];
    });
    mockClipboard(write);
    render(<ProjectActions />);
    const firstDialog = within(openImageDialog());

    await act(async () => {
      fireEvent.click(firstDialog.getByRole("button", { name: "Copy image" }));
    });
    fireEvent.click(
      firstDialog.getByRole("button", { name: "Close export dialog" }),
    );

    const reopened = openImageDialog();
    const controls = within(reopened);
    fireEvent.click(controls.getByRole("checkbox", { name: "Wall lengths" }));
    const copy = controls.getByRole<HTMLButtonElement>("button", {
      name: "Copy image",
    });
    expect(copy.disabled).toBe(true);
    fireEvent.click(copy);
    expect(write).toHaveBeenCalledOnce();
    expect(encode).toHaveBeenCalledOnce();

    const png = new Blob([], { type: "image/png" });
    const [[finishFirst]] = encode.mock.calls;
    await act(async () => finishFirst(png));
    expect(copy.disabled).toBe(false);
    expect(
      controls.getByRole("status", { name: "Image copy" }).textContent,
    ).toBe("");

    await act(async () => {
      fireEvent.click(copy);
    });
    expect(write).toHaveBeenCalledTimes(2);
    const [svg] = vi.mocked(URL.createObjectURL).mock.calls[1];
    expect(await readBlobText(svg as Blob)).toBe(previewMarkup(reopened));
    const [, [finishSecond]] = encode.mock.calls;
    await act(async () => finishSecond(png));
    expect(
      controls.getByRole("status", { name: "Image copy" }).textContent,
    ).toBe("Image copied.");
  });

  it("requires the press and click to be outside the dialog bounds", () => {
    render(<ProjectActions />);
    const dialog = openImageDialog();
    const inside = { clientX: 110, clientY: 110 };

    for (const [start, end] of [
      [inside, inside],
      [inside, backdropPoint],
      [backdropPoint, inside],
    ]) {
      pressDialog(dialog, start);
      fireEvent.click(dialog, end);
      expect(screen.getByRole("dialog")).toBe(dialog);
    }

    pressDialog(dialog, backdropPoint);
    fireEvent.pointerCancel(dialog);
    fireEvent.click(dialog, backdropPoint);
    expect(screen.getByRole("dialog")).toBe(dialog);

    clickBackdrop(dialog);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    "Close",
    "Escape",
  ])("allows %s during PNG preparation", async (action) => {
    mockPngRasterizer();
    const encode = vi
      .mocked(HTMLCanvasElement.prototype.toBlob)
      .mockImplementation(() => {});
    render(<ProjectActions />);
    const dialog = openImageDialog();
    const controls = within(dialog);
    const png = controls.getByRole<HTMLButtonElement>("button", {
      name: "Download PNG",
    });

    await act(async () => {
      fireEvent.click(png);
    });
    expect(png.disabled).toBe(true);

    if (action === "Escape") {
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
    } else {
      fireEvent.click(
        controls.getByRole("button", { name: "Close export dialog" }),
      );
    }
    expect(screen.queryByRole("dialog")).toBeNull();

    const [[finishEncoding]] = encode.mock.calls;
    await act(async () => finishEncoding(new Blob([], { type: "image/png" })));
    expect(downloads).toHaveLength(1);
  });

  it("keeps the same light plan preview across editor themes", () => {
    const { themeMode, setThemeMode } = useApp.getState();
    try {
      setThemeMode("dark");
      render(<ProjectActions />);
      const darkPreview = openImageDialog();
      const markup = previewMarkup(darkPreview);
      const svg = new DOMParser().parseFromString(markup, "image/svg+xml");
      expect(svg.querySelector("svg > rect")?.getAttribute("fill")).toBe(
        "#ffffff",
      );
      fireEvent.click(
        within(darkPreview).getByRole("button", {
          name: "Close export dialog",
        }),
      );

      setThemeMode("light");
      expect(previewMarkup(openImageDialog())).toBe(markup);
    } finally {
      setThemeMode(themeMode);
    }
  });

  it("blocks editor shortcuts when focus falls back to the document during export", () => {
    useApp.getState().selectWall("w1");
    render(
      <>
        <ProjectActions />
        <FloorPlan />
      </>,
    );
    const dialog = openImageDialog();
    const before = useApp.getState().plan;

    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(useApp.getState().plan).toBe(before);

    fireEvent.click(
      within(dialog).getByRole("button", { name: "Close export dialog" }),
    );
    fireEvent.keyDown(document.body, { key: "ArrowRight" });
    expect(useApp.getState().plan.walls[0].a.x).toBe(before.meta.gridSize);
  });

  it.each([
    "Close",
    "Escape",
    "Backdrop",
  ])("closes with %s and starts with both measurements on next time", (action) => {
    const state = useApp.getState();
    state.setMeasurementSystem("imperial");
    state.selectWall("w1");
    const before = useApp.getState();
    const history = localStorage.getItem(HISTORY_STORAGE_KEY);
    expect(history).not.toBeNull();

    render(<ProjectActions />);
    const dialog = openImageDialog();
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Wall lengths" }),
    );
    fireEvent.click(
      within(dialog).getByRole("checkbox", { name: "Room areas" }),
    );

    if (action === "Escape") {
      const editorShortcut = vi.fn();
      window.addEventListener("keydown", editorShortcut, { once: true });
      try {
        const button = within(dialog).getByRole("button", {
          name: "Download PNG",
        });
        expect(fireEvent.keyDown(button, { key: "Escape" })).toBe(true);
        expect(editorShortcut).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener("keydown", editorShortcut);
      }
      fireEvent(dialog, new Event("cancel", { cancelable: true }));
    } else if (action === "Backdrop") {
      clickBackdrop(dialog);
    } else {
      fireEvent.click(
        within(dialog).getByRole("button", { name: "Close export dialog" }),
      );
    }

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(downloads).toHaveLength(0);
    expect(useApp.getState()).toBe(before);
    expect(localStorage.getItem(HISTORY_STORAGE_KEY)).toBe(history);
    const reopened = openImageDialog();
    expect(
      within(reopened).getByRole<HTMLInputElement>("checkbox", {
        name: "Wall lengths",
      }).checked,
    ).toBe(true);
    expect(
      within(reopened).getByRole<HTMLInputElement>("checkbox", {
        name: "Room areas",
      }).checked,
    ).toBe(true);
  });

  it.each([
    { description: "at the normal resolution", x: -300, y: 400, limit: "none" },
    {
      description: "within the canvas area limit",
      x: 9500,
      y: 9500,
      limit: "area",
    },
    {
      description: "within the canvas side limit",
      x: 9500,
      y: 0,
      limit: "side",
    },
  ])("rasterizes the entire plan with an outdoor label $description", async ({
    x,
    y,
    limit,
  }) => {
    const plan = roomPlan();
    const label = plan.labels![0];
    plan.labels = [{ ...label, position: { x, y } }];
    useApp.getState().loadPlan(plan);

    const drawImage = mockPngRasterizer();
    render(<ProjectActions />);
    const dialog = openImageDialog();
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Download PNG" }),
    );
    const expected = buildExportSvg(plan);
    const [svg] = vi.mocked(URL.createObjectURL).mock.calls[0];
    const markup = await readBlobText(svg as Blob);
    const svgDoc = new DOMParser().parseFromString(markup, "image/svg+xml");
    expect(
      svgDoc.querySelector('[data-layer="plan-labels"] text')?.textContent,
    ).toBe(label.text);
    expect(markup).toBe(expected.markup);
    const [[, , , width, height]] = drawImage.mock.calls;
    expect(drawImage).toHaveBeenCalledWith(
      expect.any(HTMLImageElement),
      0,
      0,
      width,
      height,
    );
    expect(width).toBeGreaterThan(0);
    expect(height).toBeGreaterThan(0);
    expect(
      Math.abs(height - (width * expected.height) / expected.width),
    ).toBeLessThan(2);
    expect(Math.max(width, height)).toBeLessThanOrEqual(8192);
    expect(width * height).toBeLessThanOrEqual(4096 ** 2);
    if (limit === "none") {
      expect(width).toBe(Math.round(expected.width * 2));
      expect(height).toBe(Math.round(expected.height * 2));
    } else if (limit === "area") {
      expect(width * height).toBeGreaterThan(16_000_000);
    } else {
      expect(width).toBe(8192);
    }
    expect(downloads).toHaveLength(1);
    expect(downloads[0].filename).toBe("My-Plan.png");
    expect(downloads[0].blob.type).toBe("image/png");
  });
});
