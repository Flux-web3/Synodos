'use client';

import { createContext, useContext } from 'react';

/** The signed-in user's id, used only to keep device-stored analyses apart per account. */
export const UserContext = createContext('');
export const useUserId = () => useContext(UserContext);
