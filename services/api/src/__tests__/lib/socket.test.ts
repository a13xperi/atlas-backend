/**
 * Socket.IO alerts namespace + emitToUser tests
 */

jest.mock("../../lib/config", () => ({ config: { JWT_SECRET: "test-secret", NODE_ENV: "test" } }));
jest.mock("jsonwebtoken", () => ({ verify: jest.fn() }));

const nsMocks = { use: jest.fn(), on: jest.fn(), to: jest.fn(), emit: jest.fn() };
const ioOfMock = jest.fn(() => nsMocks);
const ServerCtor = jest.fn().mockImplementation(() => ({ of: ioOfMock }));
jest.mock("socket.io", () => ({ Server: ServerCtor }));

import jwt from "jsonwebtoken";
import { initSocket, emitToUser } from "../../lib/socket";

const mockJwt = jwt as jest.Mocked<typeof jwt>;

const makeServer = () => ({} as any);
const makeSocket = (opts: { token?: string; query?: string } = {}) => ({
  handshake: { auth: opts.token ? { token: opts.token } : {}, query: opts.query ? { token: opts.query } : {} },
  join: jest.fn(),
  on: jest.fn(),
} as any);

const getMiddleware = () => nsMocks.use.mock.calls[0][0] as (s: any, next: (e?: Error) => void) => void;
const getConnHandler = () => nsMocks.on.mock.calls.find(c => c[0] === "connection")![1] as (s: any) => void;

describe("namespace registration", () => {
  it("registers /alerts namespace", () => {
    initSocket(makeServer(), ["http://localhost:3000"]);
    expect(ServerCtor).toHaveBeenCalled();
    expect(ioOfMock).toHaveBeenCalledWith("/alerts");
    expect(nsMocks.use).toHaveBeenCalledTimes(1);
    expect(nsMocks.on).toHaveBeenCalledWith("connection", expect.any(Function));
  });
});

describe("auth middleware", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    nsMocks.to.mockReturnValue(nsMocks);
    initSocket(makeServer(), ["http://localhost:3000"]);
  });

  it("rejects when no token", () => {
    const socket = makeSocket();
    const next = jest.fn();
    const middleware = getMiddleware();
    middleware(socket, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: "Authentication required" }));
    expect(mockJwt.verify).not.toHaveBeenCalled();
  });

  it("rejects when verify throws (invalid/expired)", () => {
    mockJwt.verify.mockImplementation(() => {
      throw new Error("bad token");
    });
    const socket = makeSocket({ token: "bad" });
    const next = jest.fn();
    const middleware = getMiddleware();
    middleware(socket, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: "Invalid token" }));
    expect(mockJwt.verify).toHaveBeenCalledWith("bad", "test-secret");
  });

  it("accepts valid token from auth.token, sets userId, calls next()", () => {
    mockJwt.verify.mockReturnValue({ userId: "user-123" } as any);
    const socket = makeSocket({ token: "good" });
    const next = jest.fn();
    const middleware = getMiddleware();
    middleware(socket, next);
    expect(socket.userId).toBe("user-123");
    expect(next).toHaveBeenCalledWith();
    expect(mockJwt.verify).toHaveBeenCalledWith("good", "test-secret");
  });

  it("accepts token from handshake.query.token fallback", () => {
    mockJwt.verify.mockReturnValue({ userId: "user-q" } as any);
    const socket = makeSocket({ query: "qtok" });
    const next = jest.fn();
    const middleware = getMiddleware();
    middleware(socket, next);
    expect(next).toHaveBeenCalledWith();
    expect(mockJwt.verify).toHaveBeenCalledWith("qtok", "test-secret");
  });
});

describe("connection handler", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    nsMocks.to.mockReturnValue(nsMocks);
    initSocket(makeServer(), ["http://localhost:3000"]);
  });

  it("joins user:{userId} room", () => {
    const socket = makeSocket();
    socket.userId = "user-abc";
    const handler = getConnHandler();
    handler(socket);
    expect(socket.join).toHaveBeenCalledWith("user:user-abc");
    expect(socket.join).toHaveBeenCalledTimes(1);
    expect(socket.on).toHaveBeenCalledWith("disconnect", expect.any(Function));
  });

  it("does NOT join room if userId missing", () => {
    const socket = makeSocket();
    const handler = getConnHandler();
    handler(socket);
    expect(socket.join).not.toHaveBeenCalled();
  });
});

describe("emitToUser", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    nsMocks.to.mockReturnValue(nsMocks);
  });

  it("no-op before initSocket: emit not reached", () => {
    jest.resetModules();
    const { emitToUser: freshEmit } = require("../../lib/socket");
    freshEmit("user-xyz", "alert.created", { id: "a1" });
    expect(nsMocks.emit).not.toHaveBeenCalled();
  });

  it("emits to /alerts namespace, correct room, with event+data", () => {
    initSocket(makeServer(), ["http://localhost:3000"]);
    jest.clearAllMocks();
    nsMocks.to.mockReturnValue(nsMocks);
    emitToUser("user-xyz", "alert.created", { id: "a1" });
    expect(ioOfMock).toHaveBeenCalledWith("/alerts");
    expect(nsMocks.to).toHaveBeenCalledWith("user:user-xyz");
    expect(nsMocks.emit).toHaveBeenCalledWith("alert.created", { id: "a1" });
  });
});
