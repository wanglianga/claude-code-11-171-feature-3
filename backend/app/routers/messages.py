"""私信附件路由：资格判断与逐区审核沿用成员资格/帖子审核规则。

- 清单只对该社区内已批准的私信参与者开放；
- 每份附件的正文只有在“本区审核已批准 + 当前仍是成员 + 附件未停用”时才可取回；
- 未开放/停用附件一律 403，且不下发正文与登记路径；
- 附页文件只从本地虚构附件目录取回，不接受任意站内路径。
"""
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import PlainTextResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..database import get_db
from ..deps import get_current_user
from .. import models as m
from .. import services as svc
from .. import schemas as sc

router = APIRouter()
# 附页文件路由单独挂载在 /attachments 下，使其与清单声明的登记路径完全一致
pages_router = APIRouter()

ATTACHMENT_ROOT = Path(__file__).resolve().parents[2] / "attachments"


def _load_message(message_id: int, db: Session) -> m.PrivateMessage:
    msg = db.get(m.PrivateMessage, message_id)
    if msg is None:
        raise HTTPException(status_code=404, detail="私信不存在")
    return msg


@router.get("/messages")
def list_my_messages(db: Session = Depends(get_db),
                     user: m.User = Depends(get_current_user)):
    """只列出本人参与、且当前仍满足上下文成员资格的私信。"""
    msgs = db.scalars(select(m.PrivateMessage).where(
        (m.PrivateMessage.sender_id == user.id) | (m.PrivateMessage.recipient_id == user.id)
    ).order_by(m.PrivateMessage.id.desc())).all()
    out = []
    for msg in msgs:
        community = db.get(m.Community, msg.context_community_id)
        eligible = svc.is_approved_member(db, community.id, user.id)
        atts = db.scalars(select(m.MessageAttachment).where(
            m.MessageAttachment.message_id == msg.id
        ).order_by(m.MessageAttachment.ordinal)).all()
        approved = sum(1 for a in atts if svc._attachment_review_status(db, a, community.id) == m.REVIEW_APPROVED)
        out.append({
            "id": msg.id, "subject": msg.subject, "body": msg.body,
            "created_day": msg.created_day,
            "from_me": msg.sender_id == user.id,
            "context_community_id": community.id,
            "context_community_name": community.name,
            "eligible": eligible,
            "attachment_count": len(atts),
            "approved_attachment_count": approved,
        })
    return out


@router.get("/messages/{message_id}/attachments")
def message_attachments(message_id: int, db: Session = Depends(get_db),
                        user: m.User = Depends(get_current_user)):
    msg = _load_message(message_id, db)
    try:
        return svc.list_message_attachments(db, msg, user)
    except svc.DomainError as e:
        raise HTTPException(status_code=e.status, detail=e.message)


@router.get("/messages/{message_id}/attachments/manifest")
def message_attachment_manifest(message_id: int, db: Session = Depends(get_db),
                                user: m.User = Depends(get_current_user)):
    """前端预览清单：只下发可见附件的条目与登记页白名单，不含未获准正文。"""
    msg = _load_message(message_id, db)
    try:
        items = svc.list_message_attachments(db, msg, user)
    except svc.DomainError as e:
        raise HTTPException(status_code=e.status, detail=e.message)
    entries = []
    for it in items:
        entries.append({
            "id": str(it["id"]),
            "title": it["title"],
            "open": bool(it["open"] and it["view_allowed"]),
            "registeredPages": it["registered_pages"] if it["view_allowed"] else [],
            "hint": it["hint"],
            "review_status": it["review_status"],
        })
    allowed = any(e["open"] for e in entries)
    return {
        "message_id": msg.id,
        "subject": msg.subject,
        "context_community_id": msg.context_community_id,
        "context_community_name": db.get(m.Community, msg.context_community_id).name,
        "eligible": svc.is_approved_member(db, msg.context_community_id, user.id),
        "all_open": allowed,
        "entries": entries,
    }


@router.get("/messages/{message_id}/attachments/{attachment_id}")
def attachment_document(message_id: int, attachment_id: int,
                        db: Session = Depends(get_db),
                        user: m.User = Depends(get_current_user)):
    msg = _load_message(message_id, db)
    att = db.get(m.MessageAttachment, attachment_id)
    if att is None or att.message_id != msg.id:
        raise HTTPException(status_code=404, detail="附件不存在")
    try:
        doc = svc.attachment_document(db, msg, att, user)
    except svc.DomainError as e:
        raise HTTPException(status_code=e.status, detail=e.message)
    return doc


@pages_router.get("/{relative_path:path}")
def attachment_page(relative_path: str,
                    db: Session = Depends(get_db),
                    user: m.User = Depends(get_current_user)):
    """已登记的站内附页：仅从本地虚构附件目录取文件。

    附页本身的访问同样要求登录；正文不含任何用户隐私，但为避免任何人凭猜测
    遍历站内路径，仍限定在附件目录内并拒绝上溯。
    """
    assembled = f"/attachments/{relative_path}"
    try:
        norm = svc._sanitize_attachment_path(assembled)
    except svc.DomainError as e:
        raise HTTPException(status_code=e.status, detail=e.message)
    if norm != assembled:
        raise HTTPException(status_code=403, detail="附页路径未规范化")
    target = Path(str(ATTACHMENT_ROOT)) / relative_path
    try:
        resolved = target.resolve()
        root = ATTACHMENT_ROOT.resolve()
    except OSError:
        raise HTTPException(status_code=404, detail="附页不存在")
    if not resolved.is_relative_to(root) or not resolved.is_file():
        raise HTTPException(status_code=404, detail="附页不存在")
    if resolved.stat().st_size > svc.ATTACHMENT_MAX_BYTES:
        raise HTTPException(status_code=413, detail="附页超出大小上限")
    media = "text/html; charset=utf-8" if resolved.suffix == ".html" else "text/plain; charset=utf-8"
    return PlainTextResponse(resolved.read_text(encoding="utf-8"), media_type=media)


@router.post("/message-attachments/{attachment_id}/decision")
def decide_attachment(attachment_id: int, payload: sc.ReviewIn,
                      db: Session = Depends(get_db),
                      user: m.User = Depends(get_current_user)):
    try:
        review = svc.attachment_review(db, user, attachment_id, payload.approve,
                                       payload.reason, svc.current_day(db))
        db.commit()
    except svc.DomainError as e:
        raise HTTPException(status_code=e.status, detail=e.message)
    return {"attachment_id": attachment_id, "status": review.status,
            "reason": review.reason, "decided_day": review.decided_day}
