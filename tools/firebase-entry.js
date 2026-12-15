// Only the Firebase pieces the app uses, exposed to the app script as window.FirebaseSDK.
export { initializeApp } from 'firebase/app';
export { initializeAuth, indexedDBLocalPersistence, signInWithEmailAndPassword, signOut, onAuthStateChanged,
  updatePassword, reauthenticateWithCredential, EmailAuthProvider } from 'firebase/auth';
export { initializeFirestore, persistentLocalCache, persistentSingleTabManager, doc, getDoc, getDocs, collection,
  onSnapshot, updateDoc, setDoc, deleteField, serverTimestamp, terminate, clearIndexedDbPersistence,
  addDoc, query, orderBy, limit, limitToLast, where, Timestamp } from 'firebase/firestore';
