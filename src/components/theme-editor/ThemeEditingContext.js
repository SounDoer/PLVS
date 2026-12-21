import { createContext } from "react";

/** @type {import("react").Context<{colors:{label:string,value:string}[],onGesture?:(active:boolean)=>void}>} */
export const ThemeEditingContext = createContext({ colors: [] });
