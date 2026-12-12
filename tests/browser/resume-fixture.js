// One pdf.js text item, as `getTextContent` reports it, at a baseline.
export const textItem = (
  str,
  x,
  y,
  height = 10,
  width = (str.length * height) / 2,
) => ({
  str,
  transform: [height, 0, 0, height, x, y],
  width,
  height,
  hasEOL: true,
});

export const projectPair = (
  date,
  dateX,
  splitTitle = false,
  alphaBullet = true,
) => [
  textItem("Projects", 40, 750, 14, 100),
  textItem("Alpha Service", 40, 725, 10, 180),
  textItem("Oct 2025 - Nov 2025", 430, 725, 10, 130),
  ...(alphaBullet
    ? [textItem("\u2022 Built a feature.", 40, 708, 10, 250)]
    : []),
  ...(splitTitle
    ? [textItem("Beta", 40, 682, 10, 35), textItem("Service", 110, 682, 10, 70)]
    : [textItem("Beta Service", 40, 682, 10, 180)]),
  textItem(date, dateX, 682, 10, 130),
  textItem("\u2022 Reduced latency to 15 ms.", 40, 665, 10, 300),
];

export const goldenResume = `Alex Sample
alex@example.invalid

Summary
My focus is observability and storage.

Education
BSc in Computing | Example University

Awards
- Received the Department Project Award.

Work Experience
Intern | Example Systems | Jan 2025 - Jun 2025
- Reduced p95 latency from 18 ms to 9 ms.
Intern | Example Observatory | Jun 2024 - Aug 2024
- Improved indexing throughput by 80%.

Projects
Open Telemetry Adapter | Community project
- Cut lookup time by 40% across 3 projects.

Publications
- Published an analysis of cache behavior.

Technical Skills
Rust, MySQL, GitHub`;
