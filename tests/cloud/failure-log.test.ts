import { describe, expect, it } from "vitest";
import { CloudDbError, type CloudDb } from "../../src/cloud/db.js";
import { CODE, memoryDb, withCloud } from "../helpers/cloud-harness.js";

const SAID = "这句正文不能进日志";
const PASSWORD = "csrf-password-not-in-log";
const RECOVERY = "ab".repeat(32);

/** 开关一拨，数据库就不通；错误说明里故意带上不该记的东西 */
function shakyDb(): { db: CloudDb; down: (value: boolean) => void } {
  const real = memoryDb();
  let isDown = false;
  const guard = <A extends unknown[], R>(run: (...args: A) => Promise<R>) => async (...args: A): Promise<R> => {
    if (isDown) throw new CloudDbError(`${CODE} ${SAID} ${PASSWORD}`, 503);
    return run(...args);
  };
  return {
    db: {
      ...real,
      inviteOpen: guard(real.inviteOpen.bind(real)),
      findVisitor: guard(real.findVisitor.bind(real)),
      recoverVisitor: guard(real.recoverVisitor.bind(real)),
      saveVersionedFiles: guard(real.saveVersionedFiles.bind(real)),
    },
    down: (value) => {
      isDown = value;
    },
  };
}

describe("P-43 出错时的日志", () => {
  it("AC-17: 数据库不通时记下页面类别、错误名和状态码，不含邀请码、口令和正文", async () => {
    const { db, down } = shakyDb();
    const lines: string[] = [];
    await withCloud(async ({ visitor }) => {
      const stranger = visitor();
      const client = visitor();
      await client.join();
      down(true);
      const answers = [
        await stranger.get(`/i/${CODE}?from=${PASSWORD}`),
        await stranger.post("/recover", { code: RECOVERY }),
        await client.post("/chat", { csrf: PASSWORD, nonce: "abcdef012345", text: SAID }),
        await client.post("/todos/t_secret000001/done", { csrf: PASSWORD }),
        await client.get(`/?card=${PASSWORD}`),
      ];
      expect(answers.map((answer) => answer.status)).toEqual([503, 503, 503, 503, 503]);
      expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual(
        ["invite", "recovery", "chat", "board_action", "board"].map((page) => ({ event: "page_unavailable", page, error: "CloudDbError", status: 503 })),
      );
      down(false);
      expect((await client.get("/")).status).toBe(200);
    }, { db, log: (text) => lines.push(text) });
    expect(lines).toHaveLength(5);
    for (const secret of [CODE, SAID, PASSWORD, RECOVERY, "t_secret000001", "lumi_visitor"]) expect(lines.join("")).not.toContain(secret);
  });

  it("AC-17: 会话收起时没存上也记一行，不含正文；存好了就不记", async () => {
    const { db } = shakyDb();
    const save = db.saveVersionedFiles;
    const lines: string[] = [];
    await withCloud(async ({ visitor, handler }) => {
      const client = visitor();
      await client.join();
      await client.say("第一句");
      await client.waitChat(/我在。/);
      await handler.close();
      expect(lines).toEqual([]);
      db.saveVersionedFiles = async () => {
        throw new CloudDbError(SAID, 500);
      };
      await client.say(SAID);
      await client.waitChat(new RegExp(SAID));
      await handler.close();
      db.saveVersionedFiles = save;
    }, { db, log: (text) => lines.push(text) });
    expect(lines.map((line) => JSON.parse(line) as unknown)).toEqual([{ event: "session_not_saved", storage: "saving" }]);
  });
});
