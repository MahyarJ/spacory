// @vitest-environment jsdom
import { createInitialPlan } from "@app/schema";
import { useApp } from "@app/store";
import { DEFAULT_VIEW } from "@app/viewport";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import App from "./App";

import { mockPopover } from "./test/mockPopover";

mockPopover();

describe("App shell", () => {
  beforeEach(() => {
    const state = useApp.getState();
    state.loadPlan(createInitialPlan());
    state.setView(() => DEFAULT_VIEW);
    state.setTool("select");
    state.setThemeMode("system");
  });

  afterEach(() => {
    cleanup();
    localStorage.clear();
  });

  it("keeps drawing, project, history and view controls available", () => {
    render(<App />);

    const tools = within(screen.getByRole("group", { name: "Drawing tools" }));
    for (const name of [
      "Select",
      "Wall",
      "Structure",
      "Door",
      "Openings",
      "Sink",
      "Fixtures",
    ]) {
      expect(tools.getByRole("button", { name })).toBeTruthy();
    }
    const project = within(
      screen.getByRole("group", { name: "Project actions" }),
    );
    for (const name of ["Import", "Export", "Application menu"]) {
      expect(project.getByRole("button", { name })).toBeTruthy();
    }
    const history = within(screen.getByRole("group", { name: "Edit history" }));
    expect(history.getByRole("button", { name: "Undo" })).toBeTruthy();
    expect(history.getByRole("button", { name: "Redo" })).toBeTruthy();
    const logo = screen.getByRole("heading", { name: "Spacory", level: 1 });
    expect(logo.textContent).toBe("");
    expect(logo.tabIndex).toBe(-1);
  });

  it("shows the zoom percentage and only displays the current drawing hint", () => {
    render(<App />);

    const viewport = within(screen.getByRole("group", { name: "Canvas view" }));
    expect(viewport.getByText("100%")).toBeTruthy();
    fireEvent.click(viewport.getByRole("button", { name: "Zoom in" }));
    expect(viewport.getByText("125%")).toBeTruthy();
    fireEvent.click(viewport.getByRole("button", { name: "Zoom out" }));
    expect(viewport.getByText("100%")).toBeTruthy();
    expect(
      viewport.getByRole("button", { name: "Fit plan in view" }),
    ).toBeTruthy();
    expect(
      screen.queryByText(/right-drag to pan|wheel to zoom|Tool:.*Scale:/i),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Door" }));
    expect(screen.getByText(/along a wall to add a door/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(screen.queryByText(/along a wall to add a door/)).toBeNull();
  });

  it("lets the fixture icon and the chevron act independently", () => {
    render(<App />);

    const sink = screen.getByRole("button", { name: "Sink" });
    const fixtures = screen.getByRole("button", { name: "Fixtures" });
    expect(fixtures.getAttribute("title")).toBe("Fixtures");
    fireEvent.click(sink);
    expect(useApp.getState().tool).toBe("sink");
    expect(sink.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Select" }));
    expect(sink.getAttribute("aria-pressed")).toBe("false");
    fixtures.focus();
    fireEvent.keyDown(fixtures, { key: "ArrowDown" });
    expect(screen.getByRole("menu", { name: "Fixtures" })).toBeTruthy();
    const option = screen.getByRole("menuitemradio", {
      name: "Sink",
      checked: true,
    });
    expect(document.activeElement).toBe(option);
    expect(useApp.getState().tool).toBe("select");
    fireEvent.click(option);
    expect(document.activeElement).toBe(fixtures);
    expect(useApp.getState().tool).toBe("sink");
    expect(sink.getAttribute("aria-pressed")).toBe("true");
  });

  it("focuses the room name field in Properties", () => {
    const corners = [
      { x: 0, y: 0 },
      { x: 400, y: 0 },
      { x: 400, y: 300 },
      { x: 0, y: 300 },
    ];
    useApp.getState().loadPlan({
      ...createInitialPlan(),
      walls: corners.map((a, index) => ({
        id: `w${index}`,
        a,
        b: corners[(index + 1) % corners.length],
        thickness: 10,
      })),
    });
    render(<App />);

    const room = screen.getByRole("button", { name: "Room, 12 m²" });
    fireEvent.keyDown(room, { key: "Enter" });

    const properties = screen.getByRole("region", { name: "Properties" });
    const input = within(properties).getByRole("textbox", {
      name: "Room name",
    });
    expect(document.activeElement).toBe(input);
  });

  it("opens the inline editor from the selected label's properties", () => {
    const state = useApp.getState();
    const label = { id: "entry", position: { x: 200, y: 200 }, text: "Entry" };
    state.loadPlan({ ...createInitialPlan(), labels: [label] });
    state.setTool("select");
    state.selectLabels([label.id]);
    render(<App />);

    const properties = screen.getByRole("region", { name: "Properties" });
    fireEvent.click(
      within(properties).getByRole("button", { name: "Edit text" }),
    );
    const input = screen.getByRole("textbox", { name: "Label text" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "Lobby" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(useApp.getState().plan.labels).toEqual([
      { ...label, text: "Lobby" },
    ]);
    expect(screen.getByRole("region", { name: "Properties" })).toBeTruthy();
  });

  it("links to the Spacory repository in a new tab from the application menu", () => {
    render(<App />);

    expect(screen.queryByRole("link", { name: "GitHub" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "Application menu" });
    fireEvent.click(trigger);

    const panel = screen.getByRole("dialog", { name: "Application menu" });
    const github = within(panel).getByRole<HTMLAnchorElement>("link", {
      name: "GitHub",
    });
    expect(github.href).toBe("https://github.com/spacory/spacory");
    expect(github.target).toBe("_blank");
    expect(github.relList.contains("noopener")).toBe(true);

    github.focus();
    fireEvent.keyDown(github, { key: "Escape" });
    expect(screen.queryByRole("link", { name: "GitHub" })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("exposes preferences through the application menu and returns focus on Escape", () => {
    render(<App />);

    const trigger = screen.getByRole("button", { name: "Application menu" });
    expect(screen.queryByRole("group", { name: "Theme" })).toBeNull();
    fireEvent.click(trigger);
    const panel = screen.getByRole("dialog", { name: "Application menu" });
    const light = within(panel).getByRole("button", { name: "Light" });
    light.focus();
    fireEvent.click(light);
    expect(useApp.getState().themeMode).toBe("light");
    expect(
      within(panel).getByRole("group", { name: "Measurement system" }),
    ).toBeTruthy();
    fireEvent.keyDown(light, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "Application menu" }),
    ).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("focuses the application menu after a pointer click and keeps shortcuts away from the canvas", () => {
    const state = useApp.getState();
    const wall = {
      id: "wall",
      a: { x: 0, y: 0 },
      b: { x: 200, y: 0 },
      thickness: 10,
    };
    state.loadPlan({ ...createInitialPlan(), walls: [wall] });
    state.selectWall(wall.id);
    render(<App />);

    const trigger = screen.getByRole("button", { name: "Application menu" });
    expect(document.activeElement).toBe(document.body);
    fireEvent.pointerDown(trigger);
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(trigger);
    for (const key of ["ArrowRight", "]", "Delete"]) {
      fireEvent.keyDown(document.activeElement!, { key });
    }
    expect(useApp.getState().plan.walls).toEqual([wall]);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: "Application menu" }),
    ).toBeNull();
    expect(document.activeElement).toBe(trigger);

    fireEvent.click(trigger);
    const panel = screen.getByRole("dialog", { name: "Application menu" });
    const light = within(panel).getByRole("button", { name: "Light" });
    light.focus();
    fireEvent.keyDown(light, { key: "Backspace" });
    expect(useApp.getState().plan.walls).toEqual([wall]);

    fireEvent.keyDown(light, { key: "Escape" });
    fireEvent.keyDown(window, { key: "Delete" });
    expect(useApp.getState().plan.walls).toEqual([]);
  });
});
