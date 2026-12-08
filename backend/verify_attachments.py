"""私信附件后端规则验证：私信资格、审核放行、撤回/证据与路径白名单。

运行：cd backend && ../.venv/bin/python verify_attachments.py
先重建种子库，全部断言通过则退出码 0。
"""
from sqlalchemy import select

from app.database import SessionLocal
from app import models as m
from app import services as svc
import seed_data

fails: list[str] = []


def check(name: str, cond: bool, detail: str = "") -> None:
    print(f"[{'PASS' if cond else 'FAIL'}] {name}" + (f" — {detail}" if detail and not cond else ""))
    if not cond:
        fails.append(name)


def expect_error(name: str, fn, code: str | None = None) -> None:
    try:
        fn()
        check(name, False, "预期的 DomainError 未抛出")
    except svc.DomainError as e:
        check(name, code is None or e.code == code, f"code={e.code} msg={e.message}")


def u(db, username: str) -> m.User:
    return db.scalar(select(m.User).where(m.User.username == username))


def c(db, slug: str) -> m.Community:
    return db.scalar(select(m.Community).where(m.Community.slug == slug))


def main() -> int:
    seed_data.build()
    db = SessionLocal()
    alice, frank, gina, henry = u(db, "alice"), u(db, "frank"), u(db, "gina"), u(db, "henry")
    modjia, modyi = u(db, "modjia"), u(db, "modyi")
    jia, yi = c(db, "jia"), c(db, "yi")
    msg = db.scalar(select(m.PrivateMessage).where(m.PrivateMessage.sender_id == alice.id))
    check("种子包含甲区上下文的虚构私信", msg is not None and msg.context_community_id == jia.id)

    atts = db.scalars(select(m.MessageAttachment).where(
        m.MessageAttachment.message_id == msg.id).order_by(m.MessageAttachment.ordinal)).all()
    check("私信含三份附件（含一份清单声明未开放）", len(atts) == 3
          and atts[0].is_open and atts[1].is_open and not atts[2].is_open)
    check("书单二登记附页为本地附件目录路径",
          "/attachments/document.txt" in atts[1].registered_pages_json)

    # ---------- A. 私信资格：收件人必须仍具备上下文社区资格 ----------
    items = svc.list_message_attachments(db, msg, frank)
    check("甲区成员 frank 可查看私信附件清单", len(items) == 3 and items[0]["view_allowed"])
    expect_error("非甲区成员 henry 不能查看该私信附件",
                 lambda: svc.list_message_attachments(db, msg, henry), code="forbidden")

    # ---------- B. 审核规则：未批准前附件不可打开，拒批后仍不可打开 ----------
    # 第三份未开放（清单声明）且本区保持待审：永远不可打开
    expect_error("清单声明未开放的附件不可打开",
                 lambda: svc.attachment_document(db, msg, atts[2], frank), code="forbidden")

    # 新建一份待审私信，证明“先审后公开”同样适用于附件
    fresh = svc.create_private_message(
        db, alice, "gina", "乙区临时私信", "仅用于审核验证。", yi.id,
        [{"title": "待审书单", "is_open": True,
          "body_html": "<p>书单 <strong>待审</strong></p>", "registered_pages": []}],
        1,
    )
    db.commit()
    fresh_att = db.scalar(select(m.MessageAttachment).where(
        m.MessageAttachment.message_id == fresh.id))
    expect_error("未获本区审核批准的附件不可打开",
                 lambda: svc.attachment_document(db, fresh, fresh_att, gina), code="forbidden")
    svc.attachment_review(db, modyi, fresh_att.id, False, "本区不接收外部书单", 1)
    db.commit()
    expect_error("拒批后附件仍不可打开",
                 lambda: svc.attachment_document(db, fresh, fresh_att, gina), code="forbidden")
    check("拒批留下理由与审计",
          db.scalar(select(m.AttachmentReview).where(
              m.AttachmentReview.attachment_id == fresh_att.id)).reason == "本区不接收外部书单")
    expect_error("非本区审核员不能审批附件",
                 lambda: svc.attachment_review(db, modjia, fresh_att.id, True, None, 1),
                 code="forbidden")

    # ---------- C. 撤回成员资格：只影响该上下文，附件立即停用 ----------
    svc.remove_membership(db, modjia, jia, frank.id, "甲区撤资格演示", 1)
    db.commit()
    expect_error("撤资格后 frank 不能打开甲区上下文附件",
                 lambda: svc.attachment_document(db, msg, atts[0], frank), code="forbidden")
    check("撤资格后甲区附件审核被取消（不留下旧放行）",
          db.scalar(select(m.AttachmentReview).where(
              m.AttachmentReview.attachment_id == atts[0].id)).status == m.REVIEW_CANCELLED)
    # 其他社区不受影响：乙区新私信仍走正常审核并可放行
    other = svc.create_private_message(
        db, alice, "gina", "乙区正常私信", "乙区不受甲区撤资格影响。", yi.id,
        [{"title": "乙区书单", "is_open": True,
          "body_html": "<p>乙区 <strong>书单</strong></p>", "registered_pages": []}], 1)
    db.commit()
    other_att = db.scalar(select(m.MessageAttachment).where(
        m.MessageAttachment.message_id == other.id))
    svc.attachment_review(db, modyi, other_att.id, True, None, 1)
    db.commit()
    check("其他社区审核不受甲区撤资格影响",
          svc.is_approved_member(db, yi.id, gina.id)
          and svc.attachment_document(db, other, other_att, gina)["html"].find("乙区") != -1)
    expect_error("已拒批审项不能重复审批",
                 lambda: svc.attachment_review(db, modyi, fresh_att.id, True, None, 1))

    # ---------- D. 附页路径白名单 ----------
    for bad in ("/posts", "/../etc/passwd", "//evil.example/x", "https://evil.example/x",
                "/attachments/../../secret", "/attachments/"):
        expect_error(f"拒绝未登记/越界附页路径 {bad}",
                     lambda b=bad: svc._sanitize_attachment_path(b), code="invalid_page_path")
    check("接受登记目录内路径", svc._sanitize_attachment_path("/attachments/document.txt")
          == "/attachments/document.txt")
    # 通过带路径的私信尝试登记站外路径必须失败
    expect_error("私信不能登记附件目录之外的站内路径",
                 lambda: svc.create_private_message(
                     db, alice, "gina", "越界路径", "x", yi.id,
                     [{"title": "越界", "is_open": True, "body_html": "<p>x</p>",
                       "registered_pages": ["/api/posts/1"]}], 1))

    # ---------- E. 正文保持数据原样，由前端白名单重建 ----------
    check("附件正文按原样存储（含未登记标记，交由前端重建丢弃）",
          atts[1].body_html.find("<iframe") != -1
          and atts[1].body_html.find("书单 <strong>二</strong>") != -1)

    print("\n" + "=" * 50)
    if fails:
        print(f"附件规则验证失败 {len(fails)} 项：{fails}")
        return 1
    print("附件规则验证全部通过。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
