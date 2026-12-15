"""Curriculum writes shared by REST and sync. The caller owns the transaction."""

from datetime import datetime, timezone
from uuid import UUID

from pydantic.alias_generators import to_camel
from sqlmodel import Session, select

from app.core.exceptions import MutationRejected, ResourceConflictError, ResourceNotFoundError
from app.models import Assignment, ContentType, Course, Module, Submission, get_naive_utc_now
from app.models.module import CurriculumDeletion
from app.schemas.assignments import AssignmentUpdate
from app.schemas.courses import CourseUpdate
from app.schemas.modules import ModuleCreate, ModuleUpdate


def naive_due_date(value: datetime | None) -> datetime | None:
    if value is not None and value.tzinfo:
        return value.astimezone(timezone.utc).replace(tzinfo=None)
    return value


def edit_course(course: Course, changes: CourseUpdate) -> None:
    if course.is_deleted:
        raise ResourceNotFoundError("Course")
    fields = changes.model_dump(exclude_unset=True)
    if not fields or None in fields.values():
        raise ResourceConflictError("A course update requires a title or description")
    for field, value in fields.items():
        setattr(course, field, value)
    course.version += 1
    course.updated_at = get_naive_utc_now()


def lock_active_course(session: Session, course_id: UUID) -> None:
    course = session.get(Course, course_id, with_for_update={"read": True}, populate_existing=True)
    if not course or course.is_deleted:
        raise ResourceNotFoundError("Course")


def _locked_pair(session: Session, item_id: UUID, course_id: UUID) -> tuple[Module | None, Assignment | None]:
    # Always lock in this order, including when the REST request targets an assignment.
    lock_active_course(session, course_id)
    module = session.get(Module, item_id, with_for_update=True, populate_existing=True)
    assignment = session.get(Assignment, item_id, with_for_update=True, populate_existing=True)
    if any(row.course_id != course_id for row in (module, assignment) if row is not None):
        raise ResourceConflictError("Curriculum identity belongs to another course")
    return module, assignment


def _require_no_work(session: Session, assignment: Assignment) -> None:
    # The assignment lock also serializes this check with PostgreSQL FK inserts.
    existing = session.exec(select(Submission.id).where(
        Submission.assignment_id == assignment.id
    ).limit(1)).first()
    if existing is not None:
        raise ResourceConflictError("An assignment with submissions cannot be removed or made ungraded")


def save_module(session: Session, module: Module, changes: ModuleCreate | ModuleUpdate) -> None:
    """Create or patch a module and maintain exactly one submission target when graded."""
    creating = isinstance(changes, ModuleCreate)
    if creating:
        lock_active_course(session, module.course_id)
        if session.get(CurriculumDeletion, module.id):
            raise MutationRejected("Curriculum item was deleted", "deleted_parent", status_code=409)
        assignment = session.get(Assignment, module.id, with_for_update=True, populate_existing=True)
        if assignment is not None:
            raise ResourceConflictError("An assignment already uses this ID")
    else:
        current, assignment = _locked_pair(session, module.id, module.course_id)
        if current is None:
            raise ResourceNotFoundError("Module")
        module = current

    fields = changes.model_dump(exclude_unset=not creating)
    if not fields:
        raise ResourceConflictError("No module fields were supplied")
    if "due_date" in fields:
        fields["due_date"] = naive_due_date(fields["due_date"])
    kind = fields.get("content_type", module.content_type)
    if not creating:
        # Nested objects are patches too. Lists, if provided, replace the
        # corresponding list. Preserve legacy fields not in today's DTOs.
        for name in ("quiz_schema", "assignment_schema"):
            if fields.get(name) is not None:
                previous = dict(getattr(module, name) or {})
                for key in fields[name]:
                    previous.pop(to_camel(key), None)
                if name == "assignment_schema":
                    if "content" in fields:
                        previous["instructions"] = fields["content"]
                    previous.setdefault("instructions", module.content)
                fields[name] = {**previous, **fields[name]}
        if kind == ContentType.quiz and assignment and "quiz_schema" in fields and fields["quiz_schema"] is None:
            raise ResourceConflictError("Explicitly ungrade a quiz before clearing its schema")
    quiz = fields.get("quiz_schema", module.quiz_schema) or {}
    graded = kind == ContentType.assignment or (
        kind == ContentType.quiz
        and quiz.get("is_graded_assignment", quiz.get("isGradedAssignment", assignment is not None))
    )
    # Check the transition before SQLAlchemy can autoflush any changed fields.
    if not graded and assignment:
        _require_no_work(session, assignment)
        session.delete(assignment)
        # Retire this target even when no offline answer has arrived yet.
        module.assessment_generation += 1
    for name, value in fields.items():
        setattr(module, name, value)
    if kind != ContentType.quiz:
        module.quiz_schema = None
    if not graded:
        module.assignment_schema = None
    else:
        if module.assignment_schema:
            if "assignment_schema" in fields:
                module.content = module.assignment_schema["instructions"]
            elif "content" in fields:
                module.assignment_schema = {**module.assignment_schema, "instructions": module.content}
        if kind == ContentType.quiz:
            # Keep the stored flag in step with the linked row, whatever the patch omitted.
            marked = {k: v for k, v in (module.quiz_schema or {}).items() if k != "isGradedAssignment"}
            module.quiz_schema = {**marked, "is_graded_assignment": True}
        if not assignment:
            assignment = Assignment(id=module.id, course_id=module.course_id)
        assignment.title = module.title
        assignment.description = module.content
        assignment.due_date = module.due_date
        session.add(assignment)
    module.updated_at = get_naive_utc_now()
    session.add(module)


def edit_assignment(session: Session, assignment: Assignment, changes: AssignmentUpdate) -> None:
    module, current = _locked_pair(session, assignment.id, assignment.course_id)
    if current is None:
        raise ResourceNotFoundError("Assignment")
    fields = changes.model_dump(exclude_unset=True)
    if any(fields.get(key, "") is None for key in ("title", "description")):
        raise ResourceConflictError("An assignment requires a title and description")
    for name, value in fields.items():
        setattr(current, name, naive_due_date(value) if name == "due_date" else value)
    current.updated_at = get_naive_utc_now()
    if module is not None:
        module.title = current.title
        module.due_date = current.due_date
        if "description" in fields:
            module.content = current.description
            if module.assignment_schema:
                module.assignment_schema = {**module.assignment_schema, "instructions": current.description}
        module.updated_at = current.updated_at


def remove_item(session: Session, item: Module | Assignment) -> None:
    module, assignment = _locked_pair(session, item.id, item.course_id)
    if (isinstance(item, Module) and module is None) or (isinstance(item, Assignment) and assignment is None):
        raise ResourceNotFoundError("Curriculum item")
    if assignment is not None:
        _require_no_work(session, assignment)
        session.delete(assignment)
    if module is not None:
        session.delete(module)
    session.add(CurriculumDeletion(id=item.id))


def sync_module(session: Session, module: Module | None, item_id: UUID, course_id: UUID,
                entity: str, data: dict, *, legacy: bool = False) -> None:
    """Adapt legacy field names without altering the durable sync payload."""
    fields = dict(data)
    if "type" in fields:
        fields.setdefault("content_type", fields["type"])
    if "sequenceOrder" in fields:
        fields.setdefault("order_index", fields["sequenceOrder"])
    if any(key in fields for key in ("videoUrl", "video_url", "audioUrl")):
        fields.setdefault("media_url", fields.get("videoUrl") or fields.get("video_url") or fields.get("audioUrl"))
    if fields.get("due_date", fields.get("dueDate")) == "":
        fields["due_date"] = None
    if module is None:
        if "contentType" not in fields:
            fields.setdefault("content_type", "assignment" if entity == "assignment" else "reading")
        if "orderIndex" not in fields:
            fields.setdefault("order_index", 0)
        module = Module(id=item_id, course_id=course_id)
        save_module(session, module, ModuleCreate.model_validate(fields))
    else:
        schema = fields.get("assignment_schema", fields.get("assignmentSchema"))
        if (legacy and entity == "assignment" and isinstance(schema, dict)
                and "instructions" in schema and "content" in fields and not any(
                k in schema for k in ("instructionsAr", "instructions_ar")) and all(
                any(k in fields for k in names) for names in (
                    ("course_id", "courseId"), ("title",), ("order_index", "orderIndex")))):
            # Older clients resend the whole assignment and leave a deleted translation out.
            fields["assignment_schema"] = {**schema, "instructions_ar": None}
            fields.pop("assignmentSchema", None)
        save_module(session, module, ModuleUpdate.model_validate(fields))
