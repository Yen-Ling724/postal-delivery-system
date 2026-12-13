// Firebase 連線設定（網頁用的 apiKey 本來就是公開的，資料安全由 firestore.rules 保護）
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js";
import { getAuth, signInAnonymously } from "https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js";
import {
  getFirestore, doc, collection, onSnapshot, getDoc, getDocs, updateDoc,
  writeBatch, serverTimestamp, addDoc, query, orderBy, limit,
} from "https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyBMbpb5lQilPlo4NAjYbJS0bcVtYT1U7FY",
  authDomain: "postal-delivery-demo-e9559.firebaseapp.com",
  projectId: "postal-delivery-demo-e9559",
  storageBucket: "postal-delivery-demo-e9559.firebasestorage.app",
  messagingSenderId: "792853050559",
  appId: "1:792853050559:web:6aa2ee8d7fa5f9427f420a",
};

export const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getFirestore(app);

// 匿名登入：訪客不用註冊，但只有登入後才能讀寫資料（見 firestore.rules）
export async function ready() {
  if (!auth.currentUser) await signInAnonymously(auth);
  return auth.currentUser;
}

export {
  doc, collection, onSnapshot, getDoc, getDocs, updateDoc,
  writeBatch, serverTimestamp, addDoc, query, orderBy, limit,
};
