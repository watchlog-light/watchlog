-- Up Migration
-- How far each machine's clock is from the backend's (ADR-339), in milliseconds: positive when
-- it is ahead. Measured at each heartbeat of an agent that sends its own time; null for older
-- agents. Additive (ADR-107).
ALTER TABLE agent_instances ADD COLUMN clock_offset_ms bigint;
