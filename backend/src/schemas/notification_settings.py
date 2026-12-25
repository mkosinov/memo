"""Stop-crane settings + queue-clear API contract (#818, spec §3.5)."""

from pydantic import BaseModel, ConfigDict


class NotificationSettingsResponse(BaseModel):
    """The GET/PATCH settings payload: the pause state AND the queue
    counter N (XLEN of ``notification:tasks`` — the «Очистить очередь
    (N)» button); the PATCH answer reads the state from the write
    result («состояние после PATCH читается из ответа»)."""

    sending_paused: bool
    queue_length: int


class NotificationSettingsWriteBody(BaseModel):
    model_config = ConfigDict(extra="forbid")

    sending_paused: bool


class QueueClearResult(BaseModel):
    """The POST queue-clear answer: the number of deleted stream
    records N (the operator's confirm dialog counts the same unit)."""

    cleared: int
