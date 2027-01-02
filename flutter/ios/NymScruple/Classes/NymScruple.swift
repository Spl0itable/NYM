import Foundation

@_silgen_name("scr_alloc")
private func scr_alloc(_ len: Int) -> UnsafeMutablePointer<UInt8>?
@_silgen_name("scr_free")
private func scr_free(_ ptr: UnsafeMutablePointer<UInt8>?, _ len: Int)
@_silgen_name("scr_drop")
private func scr_drop(_ ptr: UnsafeMutablePointer<UInt8>?)
@_silgen_name("scr_begin")
private func scr_begin(_ ptr: UnsafePointer<UInt8>?, _ len: Int) -> UInt32
@_silgen_name("scr_step")
private func scr_step(_ id: UInt32, _ ptr: UnsafePointer<UInt8>?, _ len: Int) -> UnsafeMutablePointer<UInt8>?
@_silgen_name("scr_end")
private func scr_end(_ id: UInt32)

@_cdecl("nym_scr_alloc")
public func nymScrAlloc(_ len: Int) -> UnsafeMutablePointer<UInt8>? { scr_alloc(len) }

@_cdecl("nym_scr_free")
public func nymScrFree(_ ptr: UnsafeMutablePointer<UInt8>?, _ len: Int) { scr_free(ptr, len) }

@_cdecl("nym_scr_drop")
public func nymScrDrop(_ ptr: UnsafeMutablePointer<UInt8>?) { scr_drop(ptr) }

@_cdecl("nym_scr_begin")
public func nymScrBegin(_ ptr: UnsafePointer<UInt8>?, _ len: Int) -> UInt32 { scr_begin(ptr, len) }

@_cdecl("nym_scr_step")
public func nymScrStep(_ id: UInt32, _ ptr: UnsafePointer<UInt8>?, _ len: Int) -> UnsafeMutablePointer<UInt8>? {
  scr_step(id, ptr, len)
}

@_cdecl("nym_scr_end")
public func nymScrEnd(_ id: UInt32) { scr_end(id) }
