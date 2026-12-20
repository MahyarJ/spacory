import { FIXTURE_TYPES } from "@app/schema";
import { type Tool, useApp } from "@app/store";
import { FIXTURES } from "@geometry/fixtures";
import { IconButton } from "@ui/Button";
import { ICON_SIZE } from "@ui/constants";
import { FixtureIcon } from "@ui/FixtureSymbol";
import { FloatingBar } from "@ui/FloatingBar";
import { Menu } from "@ui/Menu";
import {
  BrickWall,
  createLucideIcon,
  DoorOpen,
  Grid2x2,
  Hand,
  MousePointer2,
  Route,
  StairsArrowUpRight,
  Type,
} from "lucide-react";
import { type ComponentType, useState } from "react";
import styles from "./DrawingTools.module.css";
import { HintBar } from "./HintBar";

type DrawingTool = {
  tool: Tool;
  label: string;
  icon: ComponentType<{ size?: string | number }>;
};

const CabinetIcon = createLucideIcon("Cabinet", [
  ["rect", { x: 3, y: 4.5, width: 18, height: 13.5, rx: 0.5, key: "case" }],
  ["path", { d: "M12 4.5V18M4 18v2h16v-2", key: "divider-and-base" }],
  [
    "circle",
    { cx: 9.5, cy: 11.25, r: 0.85, strokeWidth: 1.15, key: "left-knob" },
  ],
  [
    "circle",
    { cx: 14.5, cy: 11.25, r: 0.85, strokeWidth: 1.15, key: "right-knob" },
  ],
]);

type ToolFamily = [DrawingTool, ...DrawingTool[]];

const structureTools: ToolFamily = [
  { tool: "wall", label: "Wall", icon: BrickWall },
  { tool: "outline", label: "Outline", icon: Route },
  { tool: "stairs", label: "Stairs", icon: StairsArrowUpRight },
];

const openingTools: ToolFamily = [
  { tool: "door", label: "Door", icon: DoorOpen },
  { tool: "window", label: "Window", icon: Grid2x2 },
];

const objectTools: ToolFamily = [
  {
    tool: "sink",
    label: FIXTURES.sink.label,
    icon: (props) => <FixtureIcon type="sink" {...props} />,
  },
  { tool: "cabinets", label: "Cabinets", icon: CabinetIcon },
  ...FIXTURE_TYPES.filter((type) => type !== "sink").map(
    (type): DrawingTool => ({
      tool: type,
      label: FIXTURES[type].label,
      icon: (props) => <FixtureIcon type={type} {...props} />,
    }),
  ),
];

function ToolButton({
  tool,
  label,
  icon: Icon,
  className,
}: DrawingTool & { className?: string }) {
  const active = useApp((s) => s.tool === tool);
  const setTool = useApp((s) => s.setTool);
  const finishOutline = useApp((s) => s.finishOutline);

  return (
    <IconButton
      className={className}
      label={label}
      aria-pressed={active}
      onClick={() => {
        if (active && tool === "outline") finishOutline(false);
        else setTool(tool);
      }}
    >
      <Icon size={ICON_SIZE} />
    </IconButton>
  );
}

function ToolPicker({ label, tools }: { label: string; tools: ToolFamily }) {
  const tool = useApp((s) => s.tool);
  const setTool = useApp((s) => s.setTool);

  const [lastTool, setLastTool] = useState(tools[0]);

  const current = tools.find((item) => item.tool === tool) ?? lastTool;

  return (
    <div className={styles.toolPicker}>
      <ToolButton {...current} className={styles.pickerTool} />

      <Menu
        label={label}
        trigger="chevron"
        triggerClassName={styles.pickerChevron}
        items={tools.map((item) => {
          const Icon = item.icon;

          return {
            key: item.tool,
            label: item.label,
            icon: <Icon size={ICON_SIZE} />,
            checked: item.tool === current.tool,
            onSelect: () => {
              setLastTool(item);
              setTool(item.tool);
            },
          };
        })}
      />
    </div>
  );
}

export function DrawingTools() {
  return (
    <div className={styles.drawingTools}>
      <div className={styles.editorTools}>
        <h1 className={styles.wordmark} aria-label="Spacory">
          S
        </h1>
        <div className={styles.drawing}>
          <FloatingBar aria-label="Drawing tools" className={styles.tools}>
            <ToolButton tool="select" label="Select" icon={MousePointer2} />
            <ToolButton tool="pan" label="Pan" icon={Hand} />

            <ToolPicker label="Structure" tools={structureTools} />
            <ToolPicker label="Openings" tools={openingTools} />
            <ToolPicker label="Objects" tools={objectTools} />

            <ToolButton tool="label" label="Label" icon={Type} />
          </FloatingBar>
          <HintBar />
        </div>
      </div>
    </div>
  );
}
