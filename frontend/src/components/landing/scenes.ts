// Moving parts of each illustration, in the artwork's own pixels.
// area: centre x, centre y, half width, half height. Movement fades to nothing at its edge.
export type Part =
  // Bends around a fixed point. bend is in degrees, reach is where the full bend applies.
  | { kind: 'sway'; area: Box; from: [number, number]; reach: number; bend: number }
  // Leans sideways from the ground up. lean is in pixels at the top.
  | { kind: 'grass'; area: Box; ground: number; lean: number }
  // Rocks at the waterline and drifts a few pixels, together with its reflection.
  | { kind: 'boat'; area: Box; waterline: number; drift: number }
  // Ripples where the paint is blue, and in the boat reflections.
  | { kind: 'water'; area: Box; ripple: number };
export type Box = [number, number, number, number];
export type Scene = { width: number; height: number; parts: Part[]; still: Box[] };

export const scenes = {
  desktop: { width: 1448, height: 756, parts: [
    { kind: 'sway', area: [225,125,130,105], from: [205,45], reach: 130, bend: 2.6 },
    { kind: 'sway', area: [470,40,170,75], from: [330,20], reach: 220, bend: 1.3 },
    { kind: 'sway', area: [660,5,50,45], from: [610,-10], reach: 70, bend: 3 },
    { kind: 'sway', area: [1290,70,215,140], from: [1460,-10], reach: 300, bend: 2.3 },
    { kind: 'sway', area: [95,310,55,70], from: [60,330], reach: 60, bend: 3 },
    { kind: 'sway', area: [1420,350,75,65], from: [1460,350], reach: 70, bend: 2.6 },
    { kind: 'sway', area: [920,500,52,44], from: [921,560], reach: 75, bend: 3 },
    { kind: 'sway', area: [1024,478,62,46], from: [1032,560], reach: 95, bend: 2.6 },
    { kind: 'sway', area: [75,645,150,150], from: [60,780], reach: 170, bend: 2 },
    { kind: 'sway', area: [1340,640,175,165], from: [1400,790], reach: 190, bend: 1.8 },
    { kind: 'grass', area: [790,735,330,75], ground: 770, lean: 5 },
    { kind: 'boat', area: [637,570,75,125], waterline: 618, drift: 4 },
    { kind: 'boat', area: [847,585,36,58], waterline: 607, drift: -3 },
    { kind: 'water', area: [745,672,370,92], ripple: 1.5 },
  ], still: [[205,330,75,85], [1222,215,85,62]] },
  mobile: { width: 887, height: 1210, parts: [
    { kind: 'sway', area: [195,125,95,85], from: [170,75], reach: 100, bend: 2.8 },
    { kind: 'sway', area: [390,40,150,70], from: [290,25], reach: 170, bend: 1.5 },
    { kind: 'sway', area: [745,75,205,150], from: [900,-10], reach: 270, bend: 2.4 },
    { kind: 'sway', area: [25,480,55,85], from: [-10,440], reach: 70, bend: 2.6 },
    { kind: 'sway', area: [35,790,70,95], from: [-10,790], reach: 80, bend: 2.4 },
    { kind: 'sway', area: [875,875,45,60], from: [900,880], reach: 50, bend: 2.6 },
    { kind: 'sway', area: [565,875,46,42], from: [570,935], reach: 75, bend: 3 },
    { kind: 'sway', area: [632,850,50,42], from: [632,905], reach: 75, bend: 2.8 },
    { kind: 'sway', area: [60,1120,120,120], from: [50,1230], reach: 140, bend: 2.2 },
    { kind: 'sway', area: [820,1115,130,125], from: [860,1235], reach: 150, bend: 2 },
    { kind: 'grass', area: [500,1165,175,95], ground: 1215, lean: 5 },
    { kind: 'boat', area: [379,950,72,120], waterline: 1000, drift: 4 },
    { kind: 'boat', area: [523,968,36,58], waterline: 992, drift: -3 },
    { kind: 'water', area: [445,1065,240,100], ripple: 1.4 },
  ], still: [[150,825,65,75], [742,780,72,62]] },
  writing: { width: 750, height: 472, parts: [
    { kind: 'sway', area: [150,85,150,140], from: [170,-10], reach: 190, bend: 2 },
    { kind: 'sway', area: [555,45,110,75], from: [560,-15], reach: 110, bend: 3 },
    { kind: 'sway', area: [675,300,110,115], from: [718,340], reach: 110, bend: 2 },
    { kind: 'boat', area: [577,205,38,60], waterline: 230, drift: 3 },
    { kind: 'water', area: [560,250,135,42], ripple: 1.1 },
  ], still: [[350,150,65,90]] },
  mission: { width: 500, height: 430, parts: [
    { kind: 'sway', area: [170,85,65,60], from: [150,45], reach: 80, bend: 3.2 },
    { kind: 'sway', area: [310,30,140,60], from: [210,5], reach: 160, bend: 2 },
    { kind: 'sway', area: [95,165,50,42], from: [92,230], reach: 85, bend: 2.8 },
    { kind: 'sway', area: [422,185,50,42], from: [423,250], reach: 85, bend: 2.8 },
    { kind: 'sway', area: [355,208,30,28], from: [356,260], reach: 60, bend: 2.8 },
    { kind: 'sway', area: [75,355,90,90], from: [50,440], reach: 110, bend: 2.2 },
    { kind: 'grass', area: [400,395,110,55], ground: 435, lean: 4 },
    { kind: 'boat', area: [288,325,46,80], waterline: 353, drift: 3 },
    { kind: 'boat', area: [398,315,24,42], waterline: 327, drift: -2 },
    { kind: 'water', area: [310,365,190,55], ripple: 1.1 },
  ], still: [] },
} satisfies Record<string, Scene>;
export type SceneName = keyof typeof scenes;
