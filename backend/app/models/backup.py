"""Last result reported by the external backup runner."""

from datetime import datetime

from sqlalchemy import BigInteger, CheckConstraint
from sqlmodel import Field, SQLModel


class BackupStatus(SQLModel, table=True):
    __tablename__ = "backup_status"

    __table_args__ = (CheckConstraint("id = 1", name="ck_backup_status_singleton"),)
    id: int = Field(default=1, primary_key=True, sa_column_kwargs={"autoincrement": False})
    completed_at: datetime
    success: bool
    size_bytes: int = Field(sa_type=BigInteger)
