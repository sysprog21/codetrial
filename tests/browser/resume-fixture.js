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
