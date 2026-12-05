/**
 * Named-room membership for the Node WebSocket session registry.
 */
import type { SocketSession } from '@ndigo/dispatcher';

/**
 * Tracks room membership and prunes rooms as they empty.
 *
 * Room names are validated at the boundary (`join`/`leave`); a removed
 * session is dropped from every room by `removeSession`.
 */
export class SocketSessionRooms {
    readonly #rooms: Map<string, Set<SocketSession>> = new Map();

    /**
     * Live membership set for a room.
     *
     * @param room - The room name.
     * @returns The members, or `undefined` when the room is empty.
     */
    members(room: string): ReadonlySet<SocketSession> | undefined {
        return this.#rooms.get(room);
    }

    /**
     * Add a session to a named room.
     *
     * @param session - The session to add.
     * @param room - The room name — must be a non-empty string.
     */
    join(session: SocketSession, room: string): void {
        this.#assertRoom(room);
        let members = this.#rooms.get(room);
        if (!members) {
            members = new Set();
            this.#rooms.set(room, members);
        }
        members.add(session);
    }

    /**
     * Remove a session from a named room. Prunes empty rooms.
     *
     * @param session - The session to remove.
     * @param room - The room name — must be a non-empty string.
     */
    leave(session: SocketSession, room: string): void {
        this.#assertRoom(room);
        const members = this.#rooms.get(room);
        if (!members) {
            return;
        }
        members.delete(session);
        if (members.size === 0) {
            this.#rooms.delete(room);
        }
    }

    /**
     * Drop a session from every room, pruning rooms that empty.
     *
     * @param session - The session to remove.
     */
    removeSession(session: SocketSession): void {
        for (const [room, members] of this.#rooms) {
            if (members.delete(session) && members.size === 0) {
                this.#rooms.delete(room);
            }
        }
    }

    #assertRoom(room: string): void {
        if (typeof room !== 'string' || room.length === 0) {
            throw new RangeError(`invalid room name: ${String(room)}`);
        }
    }
}
