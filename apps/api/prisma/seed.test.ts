import { afterAll, beforeAll, describe, expect, test } from "vitest";
import prisma from "../src/lib/prisma.js";
import { seedServers } from "./seed.js";

const SERVER_ID = "test-seed-server";
const fixtures = {
  servers: [{ id: SERVER_ID, name: "Seeded Name" }],
  rolePermissions: [
    { serverId: SERVER_ID, discordRoleId: "test-seed-role", permission: "server.admin" },
  ],
};
const seeded = {
  name: "Seeded Name",
  mappings: [{ discordRoleId: "test-seed-role", permission: "server.admin" }],
};

async function cleanup() {
  await prisma.rolePermission.deleteMany({ where: { serverId: SERVER_ID } });
  await prisma.server.deleteMany({ where: { id: SERVER_ID } });
}

async function seededState() {
  const server = await prisma.server.findUnique({ where: { id: SERVER_ID } });
  const mappings = await prisma.rolePermission.findMany({
    where: { serverId: SERVER_ID },
    select: { discordRoleId: true, permission: true },
  });
  return { name: server?.name, mappings };
}

describe("seedServers", () => {
  beforeAll(cleanup);
  afterAll(cleanup);

  test("on boot only creates what is missing; a full seed restores the defaults", async () => {
    // On boot, a missing server comes with its default role mappings…
    await seedServers(prisma, { missingOnly: true, ...fixtures });
    expect(await seededState()).toEqual(seeded);

    // …and an existing server's name and revoked mappings are left alone.
    await prisma.server.update({ where: { id: SERVER_ID }, data: { name: "Renamed" } });
    await prisma.rolePermission.deleteMany({ where: { serverId: SERVER_ID } });
    await seedServers(prisma, { missingOnly: true, ...fixtures });
    expect(await seededState()).toEqual({ name: "Renamed", mappings: [] });

    await seedServers(prisma, fixtures);
    expect(await seededState()).toEqual(seeded);
  });
});
