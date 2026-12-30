import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// Next resolves this build-time client boundary; tests execute only on the server.
vi.mock("server-only", () => ({}));
